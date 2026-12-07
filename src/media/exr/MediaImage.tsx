/**
 * <img> for media items that also shows OpenEXR files (via their decoded
 * sRGB preview). Non-EXR items render exactly like a plain <img>.
 */
import React from 'react';
import { useDisplayImageUrl } from './useExr';

type MediaLike = { url?: string | null; sourceUrl?: string | null; name?: string | null; type?: string };

type Props = Omit<React.ImgHTMLAttributes<HTMLImageElement>, 'src'> & { item: MediaLike };

const MediaImage: React.FC<Props> = ({ item, className, alt, ...rest }) => {
  const src = useDisplayImageUrl(item);
  if (!src)
    return (
      <span className={className} role="img" aria-label={alt} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, letterSpacing: 0.4, opacity: 0.6 }}>
        EXR
      </span>
    );
  return <img src={src} className={className} alt={alt} {...rest} />;
};

export default MediaImage;
