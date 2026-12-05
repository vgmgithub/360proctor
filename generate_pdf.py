"""
Generate Recording_Strategy_Comparison.pdf for Sify 360° Proctor
"""

from reportlab.lib.pagesizes import A4
from reportlab.lib.units import cm
from reportlab.lib import colors
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.enums import TA_LEFT, TA_CENTER, TA_JUSTIFY
from reportlab.platypus import (
    SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle,
    HRFlowable, KeepTogether
)
from reportlab.platypus.flowables import Flowable
from reportlab.pdfgen import canvas

# ── Brand colours ────────────────────────────────────────────────────────────
BRAND   = colors.HexColor('#9dc514')   # lime green
DARK    = colors.HexColor('#1e293b')   # dark navy-gray
LIGHT   = colors.HexColor('#f8fafc')   # very light gray (alt rows)
WHITE   = colors.white
GRAY2   = colors.HexColor('#e2e8f0')   # table border / divider
CODE_BG = colors.HexColor('#f1f5f9')   # code block bg

OUTPUT = r'C:\Users\gopkr\Desktop\Recording_Strategy_Comparison.pdf'

# ── Page geometry ────────────────────────────────────────────────────────────
PAGE_W, PAGE_H = A4
MARGIN = 2 * cm

# ── Styles ───────────────────────────────────────────────────────────────────
def make_styles():
    base = getSampleStyleSheet()

    title = ParagraphStyle(
        'DocTitle',
        fontName='Helvetica-Bold',
        fontSize=24,
        textColor=DARK,
        leading=30,
        spaceAfter=4,
    )
    subtitle = ParagraphStyle(
        'DocSubtitle',
        fontName='Helvetica',
        fontSize=12,
        textColor=colors.HexColor('#475569'),
        leading=16,
        spaceAfter=2,
    )
    date_style = ParagraphStyle(
        'DocDate',
        fontName='Helvetica',
        fontSize=10,
        textColor=colors.HexColor('#94a3b8'),
        leading=14,
        spaceAfter=0,
    )
    section = ParagraphStyle(
        'SectionHead',
        fontName='Helvetica-Bold',
        fontSize=13,
        textColor=WHITE,
        leading=17,
        spaceBefore=14,
        spaceAfter=6,
        leftIndent=0,
    )
    body = ParagraphStyle(
        'Body',
        fontName='Helvetica',
        fontSize=10,
        textColor=DARK,
        leading=15,
        spaceAfter=4,
        leftIndent=0,
    )
    bullet = ParagraphStyle(
        'Bullet',
        fontName='Helvetica',
        fontSize=10,
        textColor=DARK,
        leading=15,
        spaceAfter=3,
        leftIndent=14,
        bulletIndent=0,
    )
    sub_bullet = ParagraphStyle(
        'SubBullet',
        fontName='Helvetica',
        fontSize=9.5,
        textColor=DARK,
        leading=14,
        spaceAfter=2,
        leftIndent=28,
        bulletIndent=14,
    )
    note = ParagraphStyle(
        'Note',
        fontName='Helvetica-Oblique',
        fontSize=9,
        textColor=colors.HexColor('#475569'),
        leading=13,
        spaceAfter=6,
        leftIndent=8,
        borderPad=6,
    )
    code = ParagraphStyle(
        'Code',
        fontName='Courier',
        fontSize=9,
        textColor=colors.HexColor('#1e40af'),
        leading=13,
        spaceAfter=4,
        leftIndent=14,
        backColor=CODE_BG,
        borderPad=4,
    )
    sub_head = ParagraphStyle(
        'SubHead',
        fontName='Helvetica-Bold',
        fontSize=10.5,
        textColor=DARK,
        leading=15,
        spaceBefore=6,
        spaceAfter=3,
    )
    return dict(
        title=title, subtitle=subtitle, date=date_style,
        section=section, body=body, bullet=bullet,
        sub_bullet=sub_bullet, note=note, code=code, sub_head=sub_head,
    )


# ── Section heading with colored background strip ────────────────────────────
class SectionHeading(Flowable):
    """A full-width colored bar containing section number + title."""

    def __init__(self, number, text, width):
        super().__init__()
        self.number = number
        self.text   = text
        self._width = width
        self.height = 28

    def draw(self):
        c = self.canv
        w = self._width

        # background bar
        c.setFillColor(BRAND)
        c.roundRect(0, 0, w, self.height, 4, fill=1, stroke=0)

        # number badge (slightly darker circle)
        badge_r = 10
        bx, by = 18, self.height / 2
        c.setFillColor(colors.HexColor('#7aa010'))
        c.circle(bx, by, badge_r, fill=1, stroke=0)

        # number text
        c.setFillColor(WHITE)
        c.setFont('Helvetica-Bold', 11)
        num_str = str(self.number)
        tw = c.stringWidth(num_str, 'Helvetica-Bold', 11)
        c.drawString(bx - tw / 2, by - 4, num_str)

        # title text
        c.setFont('Helvetica-Bold', 12)
        c.setFillColor(WHITE)
        c.drawString(bx + badge_r + 8, by - 4.5, self.text)

    def wrap(self, availW, availH):
        self._width = availW
        return availW, self.height


# ── Footer / page-number canvas callback ─────────────────────────────────────
class FooterCanvas(canvas.Canvas):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._saved_page_states = []

    def showPage(self):
        self._saved_page_states.append(dict(self.__dict__))
        self._startPage()

    def save(self):
        total = len(self._saved_page_states)
        for state in self._saved_page_states:
            self.__dict__.update(state)
            self._draw_footer(total)
            canvas.Canvas.showPage(self)
        canvas.Canvas.save(self)

    def _draw_footer(self, total):
        pg = self._pageNumber
        self.saveState()
        # thin brand line above footer
        self.setStrokeColor(BRAND)
        self.setLineWidth(1.2)
        self.line(MARGIN, 1.6 * cm, PAGE_W - MARGIN, 1.6 * cm)
        # footer text
        self.setFont('Helvetica', 8)
        self.setFillColor(colors.HexColor('#64748b'))
        self.drawString(MARGIN, 1.1 * cm, 'Sify 360° Proctor — Confidential')
        page_str = f'Page {pg} of {total}'
        tw = self.stringWidth(page_str, 'Helvetica', 8)
        self.drawString(PAGE_W - MARGIN - tw, 1.1 * cm, page_str)
        self.restoreState()


# ── Table helpers ─────────────────────────────────────────────────────────────
def make_table(headers, rows, col_widths, has_winner=False):
    """Build a styled table with branded header and alternating row bg."""
    usable_w = PAGE_W - 2 * MARGIN

    # scale col_widths to usable width
    total_parts = sum(col_widths)
    abs_widths = [usable_w * p / total_parts for p in col_widths]

    cell_style = ParagraphStyle(
        'TC', fontName='Helvetica', fontSize=9, textColor=DARK, leading=13
    )
    hdr_style = ParagraphStyle(
        'TH', fontName='Helvetica-Bold', fontSize=9,
        textColor=WHITE, leading=13
    )

    def cell(txt, style=cell_style):
        return Paragraph(txt, style)

    data = [[cell(h, hdr_style) for h in headers]]
    for i, row in enumerate(rows):
        data.append([cell(str(v)) for v in row])

    # build alternating row background commands
    bg_cmds = [
        ('BACKGROUND', (0, 0), (-1, 0), BRAND),
        ('ROWBACKGROUNDS', (0, 1), (-1, -1), [WHITE, LIGHT]),
    ]

    if has_winner:
        # colour the last column cells
        for i, row in enumerate(rows, start=1):
            winner = str(row[-1])
            if winner == 'Video Chunks':
                bg_cmds.append(('TEXTCOLOR', (-1, i), (-1, i), colors.HexColor('#15803d')))
                bg_cmds.append(('FONT', (-1, i), (-1, i), 'Helvetica-Bold', 9))
            elif winner == 'JPEG':
                bg_cmds.append(('TEXTCOLOR', (-1, i), (-1, i), colors.HexColor('#b45309')))
                bg_cmds.append(('FONT', (-1, i), (-1, i), 'Helvetica-Bold', 9))

    style = TableStyle([
        *bg_cmds,
        ('GRID',        (0, 0), (-1, -1), 0.4, GRAY2),
        ('TOPPADDING',  (0, 0), (-1, -1), 5),
        ('BOTTOMPADDING',(0, 0), (-1, -1), 5),
        ('LEFTPADDING', (0, 0), (-1, -1), 7),
        ('RIGHTPADDING',(0, 0), (-1, -1), 7),
        ('VALIGN',      (0, 0), (-1, -1), 'MIDDLE'),
        ('LINEBELOW',   (0, 0), (-1, 0), 1, BRAND),
    ])
    return Table(data, colWidths=abs_widths, style=style, repeatRows=1)


# ── Build document ────────────────────────────────────────────────────────────
def build_pdf():
    doc = SimpleDocTemplate(
        OUTPUT,
        pagesize=A4,
        leftMargin=MARGIN, rightMargin=MARGIN,
        topMargin=MARGIN, bottomMargin=2.2 * cm,
        title='Recording Strategy Comparison',
        author='Sify 360° Proctor',
    )

    S = make_styles()
    story = []
    usable_w = PAGE_W - 2 * MARGIN

    # ── Cover / Title block ───────────────────────────────────────────────────
    story.append(Spacer(1, 0.4 * cm))
    story.append(Paragraph('Recording Strategy Comparison', S['title']))
    story.append(Paragraph(
        'JPEG per Second vs Video Chunks &mdash; Sify 360&deg; Proctor', S['subtitle']))
    story.append(Paragraph('May 2026', S['date']))
    story.append(Spacer(1, 0.3 * cm))
    # thick brand line under title
    story.append(HRFlowable(width='100%', thickness=3, color=BRAND, spaceAfter=12))

    # ── Section 1: Overview ───────────────────────────────────────────────────
    story.append(SectionHeading(1, 'Overview', usable_w))
    story.append(Spacer(1, 6))
    story.append(Paragraph(
        'Two approaches exist for capturing exam recordings from candidate cameras:',
        S['body']))
    story.append(Paragraph(
        '<bullet>&bull;</bullet> <b>JPEG Images (1 per second):</b> Capture a still image every second '
        'from each camera and store as individual JPEG files.',
        S['bullet']))
    story.append(Paragraph(
        '<bullet>&bull;</bullet> <b>Video Chunks (current approach):</b> MediaRecorder API records in '
        '10-second WebM chunks, appended to form a continuous video file.',
        S['bullet']))

    # ── Section 2: Storage Per User ───────────────────────────────────────────
    story.append(SectionHeading(2, 'Storage Per User  (3-Hour Exam, 720p, 2 Cameras)', usable_w))
    story.append(Spacer(1, 6))

    story.append(Paragraph('<b>JPEG 1/sec:</b>', S['sub_head']))
    for line in [
        '1 image = ~80 KB',
        '2 cameras × 1/sec × 10,800 sec = 21,600 images',
        '21,600 × 80 KB = <b>1.7 GB per user</b>',
        'BUT: a candidate sitting still generates near-identical frames — no inter-frame compression benefit',
    ]:
        story.append(Paragraph(f'<bullet>&bull;</bullet> {line}', S['bullet']))

    story.append(Spacer(1, 4))
    story.append(Paragraph('<b>Video Chunks (WebM VP8/VP9):</b>', S['sub_head']))
    for line in [
        'Video codec stores <b>only what changed</b> between frames',
        'Still candidate at desk: ~200 KB/min (vs 4,800 KB/min for JPEG)',
        '2 cameras × 180 min × 200 KB = <b>~72 MB per user</b> (typical exam)',
        'Up to ~200 MB per user (active movement)',
        '<b>24× smaller</b> than JPEG for static scenes',
    ]:
        story.append(Paragraph(f'<bullet>&bull;</bullet> {line}', S['bullet']))

    # ── Section 3: At 6,000 Concurrent Users ─────────────────────────────────
    story.append(SectionHeading(3, 'At 6,000 Concurrent Users', usable_w))
    story.append(Spacer(1, 6))

    headers3 = ['Factor', 'JPEG 1/sec', 'Video Chunks']
    rows3 = [
        ['Storage per exam',
         '1.7 GB × 6,000 = <b>10.2 TB</b>',
         '~200 MB × 6,000 = <b>1.2 TB</b>'],
        ['Files on disk',
         '21,600 × 6,000 = <b>130 million files</b>',
         '~220 × 6,000 = <b>1.3 million files</b>'],
        ['Network upload',
         '80 KB/s × 2 cams × 6,000 = <b>960 MB/s</b>',
         '40 KB/s × 2 cams × 6,000 = <b>240 MB/s</b>'],
        ['Server RAM per upload',
         '~80 KB per request (low)',
         '~1 MB per request (moderate)'],
        ['Linux inode limit risk',
         '<font color="#dc2626"><b>CRITICAL — 130M files crashes filesystem</b></font>',
         '<font color="#15803d"><b>Safe — well within limits</b></font>'],
    ]
    story.append(make_table(headers3, rows3, [3, 4, 4]))
    story.append(Spacer(1, 6))
    story.append(Paragraph(
        '<b>Note:</b> Default Linux ext4 filesystem inode limit is 10–50 million. '
        'At 6,000 users × 21,600 files = 130 million files, the server will <b>stop accepting '
        'new files entirely</b>, causing exam failures.',
        S['note']))

    # ── Section 4: Time to Build a Review Video ───────────────────────────────
    story.append(SectionHeading(4, 'Time to Build a Single Review Video', usable_w))
    story.append(Spacer(1, 6))

    story.append(Paragraph('<b>JPEG approach:</b>', S['sub_head']))
    story.append(Paragraph(
        'ffmpeg -framerate 1 -i frame%05d.jpg -c:v libx264 output.mp4', S['code']))
    for line in [
        '3-hr exam = 21,600 files to READ from disk + full RE-ENCODE',
        'Time per session: <b>3–5 minutes</b>',
        'CPU usage: Very high (encoding from scratch)',
        'At 500 flagged sessions: <b>25–40 hours of CPU time</b>',
    ]:
        story.append(Paragraph(f'<bullet>&bull;</bullet> {line}', S['bullet']))

    story.append(Spacer(1, 6))
    story.append(Paragraph('<b>Video Chunks approach:</b>', S['sub_head']))
    story.append(Paragraph(
        'ffmpeg -f concat -safe 0 -i list.txt -c copy output.webm', S['code']))
    for line in [
        'No re-encoding — stream copy only',
        'Time per session: <b>3–8 seconds</b>',
        'CPU usage: Near zero (just copying bytes)',
        'At 500 flagged sessions: <b>25–65 minutes total</b>',
    ]:
        story.append(Paragraph(f'<bullet>&bull;</bullet> {line}', S['bullet']))

    story.append(Spacer(1, 4))
    story.append(Paragraph(
        'Video chunks are <b>40–60× faster</b> to compile into a reviewable video.',
        S['body']))

    # ── Section 5: Full Comparison Table ─────────────────────────────────────
    story.append(SectionHeading(5, 'Full Comparison Table', usable_w))
    story.append(Spacer(1, 6))

    headers5 = ['Factor', 'JPEG 1/sec', 'Video Chunks', 'Winner']
    rows5 = [
        ['Storage (6,000 users)',   '10.2 TB',            '1.2 TB',                 'Video Chunks'],
        ['Files on disk',           '130 million',         '1.3 million',            'Video Chunks'],
        ['Network bandwidth',       '960 MB/s',           '240 MB/s',               'Video Chunks'],
        ['Build review video',      '3–5 minutes',        '3–8 seconds',            'Video Chunks'],
        ['Admin playback',          'Needs conversion first', 'Direct play (HTTP 206)', 'Video Chunks'],
        ['Linux filesystem safety', 'Crashes at scale',   'Safe',                   'Video Chunks'],
        ['AI frame analysis',       'Native JPEG (easy)', 'Needs frame extraction', 'JPEG'],
        ['Max data loss on disconnect', '1 second',       'Up to 10 seconds',       'JPEG'],
        ['Legal evidence quality',  'Individual frames',  'Continuous video',       'Video Chunks'],
        ['Implementation complexity', 'Medium',           'Already implemented',    'Video Chunks'],
    ]
    story.append(make_table(headers5, rows5, [3, 3, 3, 2], has_winner=True))

    # ── Section 6: Recommended Hybrid Architecture ────────────────────────────
    story.append(SectionHeading(6, 'Recommended Hybrid Architecture', usable_w))
    story.append(Spacer(1, 6))

    story.append(Paragraph(
        '<b>Video Chunks &rarr; Continuous evidence recording (primary purpose)</b>',
        S['sub_head']))
    for line in [
        'MediaRecorder API, 10-second WebM chunks',
        'Server appends all chunks to single session file: primary.webm / secondary.webm',
        'HTTP 206 range requests enable direct browser seeking',
        'No merge step needed for playback',
    ]:
        story.append(Paragraph(f'<bullet>&bull;</bullet> {line}', S['bullet']))

    story.append(Spacer(1, 6))
    story.append(Paragraph(
        '<b>JPEG Snapshots every 30s &rarr; AI object detection only</b>',
        S['sub_head']))
    for line in [
        'Canvas.toDataURL() captures frame every 30 seconds',
        'Sent to server for YOLOv8 analysis (phone, laptop, book detection)',
        '~10 KB per snapshot — negligible storage',
        'Does NOT replace video recording',
    ]:
        story.append(Paragraph(f'<bullet>&bull;</bullet> {line}', S['bullet']))

    story.append(Spacer(1, 6))
    story.append(Paragraph(
        'This split gives the best of both worlds: efficient continuous recording + fast AI analysis '
        'without the storage/filesystem penalties of 1 JPEG/second.',
        S['body']))

    # ── Section 7: Final Recommendation ──────────────────────────────────────
    story.append(SectionHeading(7, 'Final Recommendation', usable_w))
    story.append(Spacer(1, 6))

    # highlighted callout box
    rec_text = (
        '<b>Video Chunks is the clear winner</b> for the Sify 360&deg; Proctor system at 6,000+ '
        'concurrent users. The JPEG-per-second approach introduces critical infrastructure risks '
        '(inode exhaustion, 10&times; storage, 4&times; bandwidth) with no meaningful benefit that '
        'cannot be achieved through periodic snapshots for AI purposes alone.'
    )
    rec_style = ParagraphStyle(
        'Rec',
        fontName='Helvetica',
        fontSize=10.5,
        textColor=DARK,
        leading=16,
        spaceAfter=0,
        leftIndent=0,
    )
    rec_table = Table(
        [[Paragraph(rec_text, rec_style)]],
        colWidths=[usable_w - 16],
        style=TableStyle([
            ('BACKGROUND',    (0, 0), (-1, -1), colors.HexColor('#f0f9e8')),
            ('LINEAFTER',     (0, 0), (0, -1),  3, BRAND),
            ('LINEBEFORE',    (0, 0), (0, -1),  3, BRAND),
            ('LINEABOVE',     (0, 0), (-1, 0),  0.5, BRAND),
            ('LINEBELOW',     (0, -1), (-1, -1), 0.5, BRAND),
            ('LEFTPADDING',   (0, 0), (-1, -1), 14),
            ('RIGHTPADDING',  (0, 0), (-1, -1), 14),
            ('TOPPADDING',    (0, 0), (-1, -1), 12),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 12),
        ])
    )
    story.append(rec_table)
    story.append(Spacer(1, 0.5 * cm))

    # ── Build ─────────────────────────────────────────────────────────────────
    doc.build(story, canvasmaker=FooterCanvas)
    print(f'PDF saved to: {OUTPUT}')


if __name__ == '__main__':
    build_pdf()
