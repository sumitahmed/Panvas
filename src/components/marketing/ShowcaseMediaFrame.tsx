import { useEffect, useRef } from 'react';
import { useReducedMotion } from 'framer-motion';

export interface ShowcaseMediaFrameProps {
  videoSrc: string;
  posterSrc: string;
  alt: string;
  width?: number;
  height?: number;
  priority?: 'high' | 'lazy';
  controls?: boolean;
  className?: string;
}

const isVideo = (src: string) => /\.(?:mp4|webm|ogg)(?:$|\?)/i.test(src);

/**
 * Drop-in showcase viewport for Panvas's two motion slots (Hero & Pro Spotlight).
 * Renders the crisp .webp poster now with zero placeholder clutter, and automatically
 * switches to <video> (or animated .webp) once `videoSrc` is set in showcaseMedia.ts.
 */
export function ShowcaseMediaFrame({
  videoSrc,
  posterSrc,
  alt,
  width = 1600,
  height = 900,
  priority = 'lazy',
  controls = false,
  className = 'pl-hero-video-frame',
}: ShowcaseMediaFrameProps) {
  const reduceMotion = useReducedMotion();
  const videoRef = useRef<HTMLVideoElement>(null);
  const src = videoSrc.trim();
  const useVideoTag = src.length > 0 && isVideo(src) && !reduceMotion;
  const imgSrc = src.length > 0 && !isVideo(src) && !reduceMotion ? src : posterSrc;

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !useVideoTag) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) void video.play().catch(() => {});
        else video.pause();
      },
      { threshold: 0.1 },
    );
    observer.observe(video);
    return () => observer.disconnect();
  }, [useVideoTag]);

  return (
    <div className={className}>
      {useVideoTag ? (
        <video
          ref={videoRef}
          className="pl-hero-video"
          autoPlay
          muted
          loop
          playsInline
          controls={controls}
          preload={priority === 'high' ? 'metadata' : 'none'}
          poster={encodeURI(posterSrc)}
          width={width}
          height={height}
          aria-label={alt}
        >
          <source src={encodeURI(src)} type={src.toLowerCase().endsWith('.webm') ? 'video/webm' : 'video/mp4'} />
        </video>
      ) : (
        <picture className="pl-showcase-pic">
          <source type="image/webp" srcSet={encodeURI(imgSrc)} />
          <img
            src={encodeURI(imgSrc)}
            alt={alt}
            className="pl-hero-video"
            width={width}
            height={height}
            loading={priority === 'high' ? 'eager' : 'lazy'}
            decoding="async"
            {...(priority === 'high' ? ({ fetchpriority: 'high' } as Record<string, string>) : {})}
          />
        </picture>
      )}
    </div>
  );
}
