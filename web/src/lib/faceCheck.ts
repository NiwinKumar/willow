/**
 * Face check before upload: product and shelf photos that show a person never leave the device (Gemini would refuse
 * them anyway, and the owner rule is that faces do not reach it). Runs in the browser only; the api's own refusal stays
 * as the second line. If no detector can load (offline, blocked CDN) the photo is allowed through, not blocked.
 */

export type FaceBox = { width: number; height: number; score: number }

export const FACE_MESSAGE = 'This looks like a photo of a person. Snap just the products.'

const MIN_SCORE = 0.7 // below this a printed face on a pack or a pattern is more likely than a person
const MIN_SHARE = 0.08 // a face narrower than 8% of the photo's short edge is a pack's model, not the person

/** True when any detection is a confident, big-enough face. Boxes are in the photo's own pixels. */
export function looksLikePerson(faces: FaceBox[], photoW: number, photoH: number): boolean {
  const short = Math.min(photoW, photoH)
  if (!(short > 0)) return false
  return faces.some((f) => f.score >= MIN_SCORE && Math.min(f.width, f.height) / short >= MIN_SHARE)
}

const DETECT_EDGE = 640 // detection runs on a small copy; faces are still found at this size

type Detect = (canvas: HTMLCanvasElement) => Promise<FaceBox[]>
let detector: Promise<Detect | null> | null = null

async function load(): Promise<Detect | null> {
  // 1. the browser's own detector, where it exists (Shape Detection API; not on iOS Safari)
  const Native = (window as unknown as { FaceDetector?: new (o?: { fastMode?: boolean }) => { detect(i: CanvasImageSource): Promise<{ boundingBox: DOMRectReadOnly }[]> } }).FaceDetector
  if (Native) {
    try {
      const d = new Native({ fastMode: true })
      await d.detect(document.createElement('canvas')).catch(() => [])
      return async (c) => (await d.detect(c)).map((f) => ({ width: f.boundingBox.width, height: f.boundingBox.height, score: 1 }))
    } catch {
      // fall through to MediaPipe
    }
  }
  // 2. MediaPipe BlazeFace (lazy chunk; wasm from the pinned package on jsDelivr, model from Google storage)
  try {
    const { FaceDetector, FilesetResolver } = await import('@mediapipe/tasks-vision')
    const fileset = await FilesetResolver.forVisionTasks('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm')
    const d = await FaceDetector.createFromOptions(fileset, {
      baseOptions: {
        modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite',
      },
      runningMode: 'IMAGE',
      minDetectionConfidence: 0.5,
    })
    return async (c) =>
      d.detect(c).detections.flatMap((x) =>
        x.boundingBox ? [{ width: x.boundingBox.width, height: x.boundingBox.height, score: x.categories[0]?.score ?? 0 }] : [],
      )
  } catch {
    return null
  }
}

/** Start loading the detector early (e.g. when the sheet opens) so the first check is quick. */
export function warmFaceCheck(): void {
  detector ??= load()
}

/** True only when a face was positively found. Any failure to check returns false (the server still refuses faces). */
export async function photoShowsPerson(file: File): Promise<boolean> {
  try {
    warmFaceCheck()
    const detect = await detector
    if (!detect) return false
    const url = URL.createObjectURL(file)
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image()
        el.onload = () => resolve(el)
        el.onerror = reject
        el.src = url
      })
      const scale = Math.min(1, DETECT_EDGE / Math.max(img.naturalWidth, img.naturalHeight))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
      canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height)
      return looksLikePerson(await detect(canvas), canvas.width, canvas.height)
    } finally {
      URL.revokeObjectURL(url)
    }
  } catch {
    return false
  }
}
