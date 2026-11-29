// A tiny, blurry preview of a photo or video (about 1 KB), sent inside the encrypted message
// (like WhatsApp): the person receiving it sees the picture's colours and shape, with the
// download circle on top, before the file itself has arrived. Also its width and height, so
// the bubble has the right shape from the start.

const EDGE = 40; // px, longest side

function draw(source, w, h) {
  const scale = Math.min(1, EDGE / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.6);
}

async function ofImage(file) {
  const bitmap = await createImageBitmap(file);
  try {
    return { thumb: draw(bitmap, bitmap.width, bitmap.height), width: bitmap.width, height: bitmap.height };
  } finally {
    bitmap.close?.();
  }
}

function ofVideo(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    let finished = false;
    const done = (value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      resolve(value);
    };
    const timer = setTimeout(() => done(null), 4000);
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.onloadeddata = () => {
      video.currentTime = Math.min(0.1, (video.duration || 1) / 2);
    };
    video.onseeked = () => {
      try {
        const { videoWidth: w, videoHeight: h } = video;
        done(w ? { thumb: draw(video, w, h), width: w, height: h, duration: Number.isFinite(video.duration) ? Math.round(video.duration) : undefined } : null);
      } catch {
        done(null);
      }
    };
    video.onerror = () => done(null);
    video.src = url;
  });
}

/** → { thumb (data URL), width, height, duration? } or null (not a photo/video, or unreadable). */
export async function makeThumb(file, type) {
  try {
    if (type === 'image') return await ofImage(file);
    if (type === 'video') return await ofVideo(file);
  } catch {
    /* no preview then */
  }
  return null;
}
