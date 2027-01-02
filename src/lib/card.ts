import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Resvg } from '@resvg/resvg-js'
import satori from 'satori'
import sharp from 'sharp'
import { hasContextLine } from './formats.js'
import type { Article } from './types.js'

/**
 * Renders a dark-mode Inshorts card PNG matching real Android screenshots:
 * - Official Inshorts squircle icon (assets/inshorts-icon.png)
 * - Real Roboto Regular (400) body / Medium (500) headline & wordmark (matches real ~16-17% ink density so Telegram JPEG stays crisp on zoom)
 * - 2× supersampled Satori/Resvg rendering downsampled via Lanczos3 for razor-clean edges & typography
 * - Pixel-matched floating stadium pills (inshorts left, larger save+share right) + subtle top-right ••• menu circle
 * - Compact 1080×1640–1740 proportion so Telegram's 1280px preview keeps sharp ~800–830px text width
 */
const CARD_WIDTH = 1080
const RENDER_SCALE = 2
const CARD_TOP_RADIUS = 28
const PAD_LEFT = 51
const PAD_RIGHT = 52
const FOOTER_PAD_LEFT = 62
const LEFT_PILL_W = 238
const LEFT_PILL_H = 74
const LEFT_PILL_INSET = 20
const RIGHT_PILL_W = 230
const RIGHT_PILL_H = 96
const RIGHT_PILL_INSET = 0
const MENU_BTN_SIZE = 68
const MENU_BTN_TOP = 29
const MENU_BTN_RIGHT = 26

let assetCache: { light: Buffer; regular: Buffer; medium: Buffer; bold: Buffer; iconDataUrl: string } | null = null

function loadAssets() {
  if (assetCache) return assetCache
  const candidates = [
    fileURLToPath(new URL('../../assets', import.meta.url)),
    resolve(process.cwd(), 'assets'),
  ]
  for (const dir of candidates) {
    try {
      const light = readFileSync(resolve(dir, 'fonts/Roboto-Light.ttf'))
      const regular = readFileSync(resolve(dir, 'fonts/Roboto-Regular.ttf'))
      const medium = readFileSync(resolve(dir, 'fonts/Roboto-Medium.ttf'))
      const bold = readFileSync(resolve(dir, 'fonts/Roboto-Bold.ttf'))
      const iconBuf = readFileSync(resolve(dir, 'inshorts-icon.png'))
      assetCache = { light, regular, medium, bold, iconDataUrl: `data:image/png;base64,${iconBuf.toString('base64')}` }
      return assetCache
    } catch {
      // try next path
    }
  }
  throw new Error('Card assets (Roboto fonts / inshorts-icon.png) not found in assets/')
}

interface FetchedImage {
  rawBuffer: Buffer
  width: number | null
  height: number | null
}

async function fetchImage(url: string | null | undefined): Promise<FetchedImage | null> {
  if (!url || !/^https?:\/\//i.test(url)) return null
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; inshorts-card-renderer/1.0)',
        Accept: 'image/webp,image/jpeg,image/png,image/gif,*/*;q=0.8',
      },
      signal: AbortSignal.timeout(8_000),
    })
    if (!res.ok) return null
    const rawBuffer = Buffer.from(await res.arrayBuffer())
    if (rawBuffer.length < 512) return null
    const meta = await sharp(rawBuffer).metadata()
    return { rawBuffer, width: meta.width ?? null, height: meta.height ?? null }
  } catch {
    return null
  }
}

function relativeTimeLabel(iso: string | null | undefined, timeZone?: string): string {
  if (!iso) return ''
  const ts = Date.parse(iso)
  if (Number.isNaN(ts)) return ''
  const diffMin = Math.max(0, Math.round((Date.now() - ts) / 60_000))
  if (diffMin < 60) return diffMin <= 2 ? 'just now' : `${diffMin} minutes ago`
  const diffHours = Math.round(diffMin / 60)
  if (diffHours <= 8) return 'few hours ago'
  if (diffHours < 24) return `${diffHours} hours ago`
  if (diffHours < 48) return 'yesterday'
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: timeZone || 'Asia/Kolkata',
      day: 'numeric',
      month: 'short',
    }).format(new Date(ts))
  } catch {
    return ''
  }
}

function buildByline(a: Article, timeZone?: string): string {
  const parts = [relativeTimeLabel(a.publishedAt, timeZone), a.author?.trim(), a.source?.name?.trim()].filter(Boolean)
  return parts.join(' | ')
}

function estimateLines(text: string, maxCharsPerLine: number): number {
  const words = text.trim().split(/\s+/).filter(Boolean)
  if (!words.length) return 0
  let lines = 1
  let cur = 0
  for (const w of words) {
    const next = cur === 0 ? w.length : cur + 1 + w.length
    if (next > maxCharsPerLine && cur > 0) {
      lines++
      cur = w.length
    } else {
      cur = next
    }
  }
  return lines
}

async function renderSatoriPng(node: VNode, width: number, height: number, fonts: ReturnType<typeof loadAssets>): Promise<Buffer> {
  const svg = await satori(node as unknown as Parameters<typeof satori>[0], {
    width,
    height,
    fonts: [
      { name: 'Roboto', data: fonts.light, weight: 300, style: 'normal' },
      { name: 'Roboto', data: fonts.regular, weight: 400, style: 'normal' },
      { name: 'Roboto', data: fonts.medium, weight: 500, style: 'normal' },
      { name: 'Roboto', data: fonts.bold, weight: 700, style: 'normal' },
    ],
  })
  const hiRes = Buffer.from(new Resvg(svg, { fitTo: { mode: 'width', value: width * RENDER_SCALE } }).render().asPng())
  return sharp(hiRes).resize(width, height, { kernel: 'lanczos3' }).png().toBuffer()
}

async function blurredBottomStrip(rawBuffer: Buffer | null, width: number, height: number): Promise<string | null> {
  if (!rawBuffer) return null
  try {
    const png = await sharp(rawBuffer)
      .resize(width, height, { fit: 'cover', position: 'center', kernel: 'lanczos3' })
      .blur(48)
      .modulate({ brightness: 0.36, saturation: 1.05 })
      .png()
      .toBuffer()
    return `data:image/png;base64,${png.toString('base64')}`
  } catch {
    return null
  }
}

export interface CardOptions {
  /** Optional pill label on the seam. Defaults to "inshorts". */
  brand?: string
  timeZone?: string
}

type VNode = { type: string; props: Record<string, unknown> }
const h = (type: string, props: Record<string, unknown>, ...children: (VNode | string | null | undefined | false)[]): VNode => ({
  type,
  props: {
    ...props,
    children: children.flat().filter((c) => c !== null && c !== undefined && c !== false),
  },
})

function bookmarkIconSvg(): VNode {
  // Matches real Inshorts Android outline bookmark (wider silhouette, rounded shoulders, shallow V-notch, thicker stroke)
  return h(
    'svg',
    { width: '36', height: '42', viewBox: '0 0 24 28', fill: 'none', style: { display: 'flex' } },
    h('path', {
      d: 'M4.5 5.2A2.7 2.7 0 0 1 7.2 2.5h9.6a2.7 2.7 0 0 1 2.7 2.7v19.8l-7.5-4.7-7.5 4.7V5.2z',
      stroke: '#C8CCD1',
      strokeWidth: '2.55',
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    }),
  )
}

function shareIconSvg(): VNode {
  // Matches real Inshorts Android share icon (larger rings, tighter triangle, short connectors meeting ring edges)
  return h(
    'svg',
    { width: '40', height: '44', viewBox: '0 0 24 26', fill: 'none', style: { display: 'flex' } },
    h('circle', { cx: '18.2', cy: '5.2', r: '3.2', stroke: '#C8CCD1', strokeWidth: '2.55' }),
    h('circle', { cx: '5.8', cy: '13', r: '3.2', stroke: '#C8CCD1', strokeWidth: '2.55' }),
    h('circle', { cx: '18.2', cy: '20.8', r: '3.2', stroke: '#C8CCD1', strokeWidth: '2.55' }),
    h('path', { d: 'M8.6 11.2l6.8-4.2M8.6 14.8l6.8 4.2', stroke: '#C8CCD1', strokeWidth: '2.55', strokeLinecap: 'round' }),
  )
}

function menuDotsSvg(): VNode {
  return h(
    'svg',
    { width: `${MENU_BTN_SIZE}`, height: `${MENU_BTN_SIZE}`, viewBox: '0 0 68 68', fill: 'none', style: { display: 'flex' } },
    h('circle', { cx: '34', cy: '34', r: '33', fill: 'rgba(0,0,0,0.34)' }),
    h('circle', { cx: '20', cy: '34', r: '3.9', fill: '#FFFFFF' }),
    h('circle', { cx: '34', cy: '34', r: '3.9', fill: '#FFFFFF' }),
    h('circle', { cx: '48', cy: '34', r: '3.9', fill: '#FFFFFF' }),
  )
}

export async function renderArticleCard(a: Article, opts: CardOptions = {}): Promise<Buffer> {
  const assets = loadAssets()
  const img = await fetchImage(a.imageUrl)
  const hasBottom = hasContextLine(a)
  const byline = buildByline(a, opts.timeZone)
  const pillLabel = (opts.brand?.trim() || 'inshorts').slice(0, 26)
  const useInshortsMark = pillLabel.toLowerCase() === 'inshorts'

  const naturalHeight = img?.width && img?.height ? Math.round((CARD_WIDTH * img.height) / img.width) : 640
  const imageHeight = Math.max(590, Math.min(680, naturalHeight))

  const titleText = a.title.trim()
  const bodyText = (a.content ?? '').trim()
  const bottomText = hasBottom ? a.subtitle!.trim() : ''

  const contentWidth = CARD_WIDTH - PAD_LEFT - PAD_RIGHT
  const titleFontSize = 51
  const titleLineHeight = 1.314 // exact 67px pitch matching real Inshorts screenshots
  const bodyFontSize = 47
  const bodyLineHeight = 1.468 // exact 69px pitch matching real Inshorts screenshots

  const titleLines = estimateLines(titleText, 38)
  const bodyLines = estimateLines(bodyText, 43)
  const bottomLines = hasBottom ? estimateLines(bottomText, 45) : 0

  // Exact measured vertical rhythm from real Android Inshorts screenshots (normalized to 1080px width):
  // seam → headline cap-top = 69px | headline → body pitch = 74px | body pitch = 69px | last body → byline gap = 50px
  const topPad = 56
  const titleToBodyGap = 6
  const bodyToBylineGap = 32
  const bottomPad = hasBottom ? 52 : 58

  const bodySectionHeight = Math.ceil(
    topPad +
      titleLines * titleFontSize * titleLineHeight +
      titleToBodyGap +
      bodyLines * bodyFontSize * bodyLineHeight +
      (byline ? bodyToBylineGap + 40 : 0) +
      bottomPad,
  )
  const bottomStripHeight = hasBottom ? Math.max(186, 128 + bottomLines * 50) : 0
  const lowerHeight = bodySectionHeight + bottomStripHeight
  const totalHeight = imageHeight + lowerHeight

  // 1. Top photo buffer with authentic rounded top corners (bottom stays square flush against seam)
  let photoPipe: ReturnType<typeof sharp>
  if (img) {
    photoPipe = sharp(img.rawBuffer)
      .flatten({ background: '#11161d' })
      .resize(CARD_WIDTH, imageHeight, { fit: 'cover', position: 'center', kernel: 'lanczos3' })
    if (img.width && img.width < CARD_WIDTH) {
      photoPipe = photoPipe.sharpen({ sigma: 0.85, m1: 0.8, m2: 1.5 })
    }
  } else {
    photoPipe = sharp({
      create: { width: CARD_WIDTH, height: imageHeight, channels: 4, background: { r: 17, g: 22, b: 29, alpha: 1 } },
    })
  }
  const roundedTopMask = Buffer.from(
    `<svg width="${CARD_WIDTH}" height="${imageHeight}" xmlns="http://www.w3.org/2000/svg">` +
      `<path d="M0,${CARD_TOP_RADIUS} Q0,0 ${CARD_TOP_RADIUS},0 L${CARD_WIDTH - CARD_TOP_RADIUS},0 Q${CARD_WIDTH},0 ${CARD_WIDTH},${CARD_TOP_RADIUS} L${CARD_WIDTH},${imageHeight} L0,${imageHeight} Z" fill="#fff"/>` +
      `</svg>`,
  )
  const photoBuf = await photoPipe
    .ensureAlpha()
    .composite([{ input: roundedTopMask, blend: 'dest-in' }])
    .png()
    .toBuffer()

  // 2. Lower text body + optional blurred footer
  const bottomBgUrl = hasBottom ? await blurredBottomStrip(img?.rawBuffer ?? null, CARD_WIDTH, bottomStripHeight) : null
  const lowerNode = h(
    'div',
    {
      style: {
        width: `${CARD_WIDTH}px`,
        height: `${lowerHeight}px`,
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: '#000000',
        fontFamily: 'Roboto',
      },
    },
    h(
      'div',
      {
        style: {
          width: `${contentWidth}px`,
          height: `${bodySectionHeight - topPad - bottomPad}px`,
          display: 'flex',
          flexDirection: 'column',
          padding: `${topPad}px ${PAD_RIGHT}px ${bottomPad}px ${PAD_LEFT}px`,
          backgroundColor: '#000000',
        },
      },
      h(
        'div',
        {
          style: {
            width: `${contentWidth}px`,
            color: '#F2F3F4',
            fontSize: `${titleFontSize}px`,
            fontWeight: 500,
            lineHeight: titleLineHeight,
            letterSpacing: '-0.005em',
          },
        },
        titleText,
      ),
      h(
        'div',
        {
          style: {
            width: `${contentWidth}px`,
            color: '#C9CCD1',
            fontSize: `${bodyFontSize}px`,
            fontWeight: 400,
            lineHeight: bodyLineHeight,
            marginTop: `${titleToBodyGap}px`,
          },
        },
        bodyText,
      ),
      byline
        ? h(
            'div',
            {
              style: {
                width: `${contentWidth}px`,
                color: '#7D8289',
                fontSize: '31px',
                fontWeight: 400,
                marginTop: `${bodyToBylineGap}px`,
              },
            },
            byline,
          )
        : null,
    ),
    hasBottom
      ? h(
          'div',
          {
            style: {
              width: `${CARD_WIDTH}px`,
              height: `${bottomStripHeight}px`,
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center',
              position: 'relative',
              overflow: 'hidden',
              backgroundColor: '#0d1218',
            },
          },
          bottomBgUrl
            ? h('img', {
                src: bottomBgUrl,
                width: CARD_WIDTH,
                height: bottomStripHeight,
                style: { position: 'absolute', top: '0px', left: '0px', width: `${CARD_WIDTH}px`, height: `${bottomStripHeight}px`, objectFit: 'cover' },
              })
            : null,
          h('div', {
            style: {
              position: 'absolute',
              top: '0px',
              left: '0px',
              width: `${CARD_WIDTH}px`,
              height: '40px',
              display: 'flex',
              backgroundImage: 'linear-gradient(to bottom, rgba(0,0,0,0.65) 0%, rgba(0,0,0,0) 100%)',
            },
          }),
          h(
            'div',
            {
              style: {
                position: 'relative',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'flex-start',
                width: `${CARD_WIDTH - FOOTER_PAD_LEFT - PAD_RIGHT}px`,
                height: `${bottomStripHeight - 52}px`,
                padding: `52px ${PAD_RIGHT}px 0px ${FOOTER_PAD_LEFT}px`,
                gap: '12px',
              },
            },
            h('div', { style: { width: `${CARD_WIDTH - FOOTER_PAD_LEFT - PAD_RIGHT}px`, color: '#D5D8DC', fontSize: '39px', fontWeight: 400, lineHeight: 1.2 } }, bottomText),
            h('div', { style: { width: `${CARD_WIDTH - FOOTER_PAD_LEFT - PAD_RIGHT}px`, color: '#B0B5BC', fontSize: '35px', fontWeight: 300, lineHeight: 1.2 } }, 'Tap to know more'),
          ),
        )
      : null,
  )

  // 3. Pixel-matched floating stadium pills + top-right ••• menu circle (2× supersampled, composited via sharp)
  // Note: Satori uses CSS box-sizing: content-box, so never add padding onto the fixed outer width.
  const leftPillW = useInshortsMark ? LEFT_PILL_W : Math.min(340, Math.max(200, 96 + pillLabel.length * 19))
  const leftPillNode = h(
    'div',
    {
      style: {
        width: `${leftPillW}px`,
        height: `${LEFT_PILL_H}px`,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#000000',
        borderRadius: `${LEFT_PILL_H / 2}px`,
        gap: '12px',
        fontFamily: 'Roboto',
      },
    },
    useInshortsMark
      ? h('img', { src: assets.iconDataUrl, width: 42, height: 42, style: { width: '42px', height: '42px', display: 'flex' } })
      : h('div', { style: { width: '14px', height: '14px', borderRadius: '4px', backgroundColor: '#E83E34', display: 'flex' } }),
    h('div', { style: { color: '#F5F6F7', fontSize: '38px', fontWeight: 500, letterSpacing: '-0.015em', display: 'flex', paddingBottom: '3px' } }, pillLabel),
  )

  const rightPillNode = h(
    'div',
    {
      style: {
        width: `${RIGHT_PILL_W}px`,
        height: `${RIGHT_PILL_H}px`,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#000000',
        borderRadius: `${RIGHT_PILL_H / 2}px`,
        gap: '54px',
      },
    },
    bookmarkIconSvg(),
    shareIconSvg(),
  )

  const menuBtnNode = h(
    'div',
    {
      style: {
        width: `${MENU_BTN_SIZE}px`,
        height: `${MENU_BTN_SIZE}px`,
        display: 'flex',
      },
    },
    menuDotsSvg(),
  )

  const [lowerBuf, leftPillBuf, rightPillBuf, menuBtnBuf] = await Promise.all([
    renderSatoriPng(lowerNode, CARD_WIDTH, lowerHeight, assets),
    renderSatoriPng(leftPillNode, leftPillW, LEFT_PILL_H, assets),
    renderSatoriPng(rightPillNode, RIGHT_PILL_W, RIGHT_PILL_H, assets),
    renderSatoriPng(menuBtnNode, MENU_BTN_SIZE, MENU_BTN_SIZE, assets),
  ])

  return sharp({
    create: { width: CARD_WIDTH, height: totalHeight, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } },
  })
    .composite([
      { input: photoBuf, left: 0, top: 0 },
      { input: menuBtnBuf, left: CARD_WIDTH - MENU_BTN_RIGHT - MENU_BTN_SIZE, top: MENU_BTN_TOP },
      { input: lowerBuf, left: 0, top: imageHeight },
      { input: leftPillBuf, left: LEFT_PILL_INSET, top: imageHeight - Math.round(LEFT_PILL_H / 2) },
      { input: rightPillBuf, left: CARD_WIDTH - RIGHT_PILL_INSET - RIGHT_PILL_W, top: imageHeight - Math.round(RIGHT_PILL_H / 2) },
    ])
    .png({ compressionLevel: 9, adaptiveFiltering: true })
    .toBuffer()
}
