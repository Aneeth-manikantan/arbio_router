// Photos from guests: Gemini reads the image and the network gets it as words it can route on.
// The reading is appended to the guest's message, so the classifier, the rules and the reply all "see" the photo.
import { PHOTO_READER } from './prompts.mjs';
import { partners, lookAtImage } from './partners.mjs';

const MAX_BYTES = 6 * 1024 * 1024;

/** dataUrl: "data:image/jpeg;base64,…". Returns { reading, note } — reading is null if Gemini is off or fails. */
export async function readPhoto(dataUrl) {
  const m = /^data:(image\/(?:jpeg|png|webp|heic|heif));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) return { reading: null, note: 'Not a supported image (jpeg, png, webp, heic)' };
  if (m[2].length * 0.75 > MAX_BYTES) return { reading: null, note: 'Image too large' };
  if (!partners.gemini()) return { reading: null, note: 'Gemini is not configured' };
  try {
    const r = await lookAtImage({ imageBase64: m[2], mimeType: m[1], prompt: PHOTO_READER.prompt, schema: PHOTO_READER.schema });
    return { reading: { ...r.data, model: r.model, ms: r.ms }, note: null };
  } catch (e) {
    return { reading: null, note: `Gemini failed: ${e.message}` };
  }
}

/** The text the network processes: the guest's words + what the photo shows. */
export function withPhoto(text, reading) {
  if (!reading) return text;
  const seen = `${reading.description}${reading.visibleText ? ` Display/label shows: "${reading.visibleText}".` : ''}${reading.healthOrSafety ? ' Possible health or safety risk.' : ''}`;
  return `${text ? `${text}\n` : ''}[Photo from the guest: ${seen}]`;
}
