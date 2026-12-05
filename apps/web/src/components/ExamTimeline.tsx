import { useEffect, useRef } from 'react';
import type { TimelineSnapshot } from '../lib/types.js';

// ── Exam evidence timeline (v3.5.32, extended v3.5.34, v3.5.37) ──────────────
// A single horizontal strip of every flagged frame captured during the exam —
// counted violations AND advisory-only signals (looking-away, camera-angle
// changes, phone movement) — in chronological order (oldest → newest, left →
// right). Advisory entries are visually distinguished by a dashed border since
// they never count toward termination, unlike violations. Each thumbnail
// overlays the flag name (top), device-source sticker (💻 laptop / 📱 room,
// just above the timestamp), and the capture time (bottom). The strip
// auto-scrolls to the newest frame as events arrive, so the latest evidence
// is always in view.
export function ExamTimeline({ items }: { items: TimelineSnapshot[] }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const countRef  = useRef(0);

  // Keep the newest frame in view: scroll to the right edge whenever the count
  // grows. Guarded on count so a re-render that didn't add a frame won't yank
  // the strip away from where the examiner may have scrolled back to look.
  useEffect(() => {
    if (items.length > countRef.current && scrollRef.current) {
      scrollRef.current.scrollLeft = scrollRef.current.scrollWidth;
    }
    countRef.current = items.length;
  }, [items.length]);

  if (items.length === 0) return null;

  return (
    <section className="exam-timeline">
      <div className="exam-timeline__title">
        🕒 Evidence timeline
        <span className="exam-timeline__count">{items.length}</span>
      </div>
      <div className="exam-timeline__strip" ref={scrollRef}>
        {items.map((snap, i) => (
          <figure
            key={`${snap.kind}-${snap.label}-${snap.ts}-${i}`}
            className={`exam-timeline__item exam-timeline__item--${snap.kind}`}
          >
            <img src={snap.frame} alt={`${snap.label} at ${new Date(snap.ts).toLocaleTimeString()}`} className="exam-timeline__img" />
            <figcaption className="exam-timeline__flag">
              <span className="exam-timeline__flag-icon">{snap.icon}</span>
              {snap.label}
            </figcaption>
            <span className={`exam-timeline__src exam-timeline__src--${snap.source}`}>
              {snap.source === 'primary' ? '💻 Laptop' : '📱 Room'}
            </span>
            <span className="exam-timeline__ts">{new Date(snap.ts).toLocaleTimeString()}</span>
          </figure>
        ))}
      </div>
    </section>
  );
}
