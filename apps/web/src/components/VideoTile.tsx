import { useRef } from 'react';

export function VideoTile({
  label, videoRef, canvasRef,
}: { label: string; videoRef: React.RefObject<HTMLVideoElement>; canvasRef: React.RefObject<HTMLCanvasElement> }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  // Match the tile's aspect ratio to the camera's REAL frame so nothing is
  // cropped. A phone held in portrait sends a tall frame; without this the
  // landscape box + object-fit:cover would chop off its top and bottom. Fires
  // on metadata load and again on `resize` (orientation flips change the ratio).
  const fitToVideo = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    const v = e.currentTarget;
    if (wrapRef.current && v.videoWidth && v.videoHeight) {
      wrapRef.current.style.aspectRatio = `${v.videoWidth} / ${v.videoHeight}`;
    }
  };
  return (
    <div className="video-tile">
      <p className="video-tile__label">{label}</p>
      <div className="video-tile__wrap" ref={wrapRef}>
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="video-tile__video"
          onLoadedMetadata={fitToVideo}
          onResize={fitToVideo}
        />
        <canvas ref={canvasRef} className="video-tile__canvas" />
      </div>
    </div>
  );
}
