import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Resvg } from '@resvg/resvg-js'
import satori from 'satori'
import sharp from 'sharp'
import { hasContextLine } from './formats.js'
import type { Article } from './types.js'

// Measured directly from real 1080px-normalized Inshorts Android screenshots
const CARD_WIDTH = 1080
const PAD_LEFT = 32
const PAD_RIGHT = 40

let fontCache: { regular: Buffer; medium: Buffer; bold: Buffer } | null = null

function loadFonts() {
  if (fontCache) return fontCache
  const candidates = [
    fileURLToPath(new URL('../../assets/fonts', import.meta.url)),
    resolve(process.cwd(), 'assets/fonts'),
  ]
  for (const dir of candidates) {
    try {
      const regular = readFileSync(resolve(dir, 'Roboto-Regular.ttf'))
      const medium = readFileSync(resolve(dir, 'Roboto-Medium.ttf'))
      const bold = readFileSync(resolve(dir, 'Roboto-Bold.ttf'))
      fontCache = { regular, medium, bold }
      return fontCache
    } catch {
      // try next path
    }
  }
  throw new Error('Card fonts (Roboto-*.ttf) not found in assets/fonts')
}

interface FetchedImage {
  rawBuffer: Buffer
  dataUrl: string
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
    // Convert any input format (including WebP/AVIF from Inshorts) into crisp JPEG for satori.
    const meta = await sharp(rawBuffer).metadata()
    const jpegBuf = await sharp(rawBuffer).flatten({ background: '#11161d' }).jpeg({ quality: 92 }).toBuffer()
    return {
      rawBuffer,
      dataUrl: `data:image/jpeg;base64,${jpegBuf.toString('base64')}`,
      width: meta.width ?? null,
      height: meta.height ?? null,
    }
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

/** Builds a muted, full-bleed blurred photo footer matching the real Inshorts app. */
async function blurredBottomStrip(rawBuffer: Buffer | null, width: number, height: number): Promise<string | null> {
  if (!rawBuffer) return null
  try {
    const png = await sharp(rawBuffer)
      .resize(width, height, { fit: 'cover', position: 'center' })
      .blur(62)
      .modulate({ brightness: 0.34, saturation: 0.95 })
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

/** Crisp Inshorts coral-red rounded square icon mark with fine white dot-and-bar glyph. */
function inshortsIconSvg(): VNode {
  return h(
    'svg',
    { width: '44', height: '44', viewBox: '0 0 40 40', fill: 'none', style: { display: 'flex' } },
    h('rect', { width: '40', height: '40', rx: '9', fill: '#EB4338' }),
    h('rect', { x: '9.5', y: '11.5', width: '9', height: '3.3', rx: '1.65', fill: '#FFFFFF' }),
    h('circle', { cx: '23', cy: '13.15', r: '1.85', fill: '#FFFFFF' }),
    h('circle', { cx: '28.5', cy: '13.15', r: '1.85', fill: '#FFFFFF' }),
    h('circle', { cx: '11.35', cy: '20', r: '1.85', fill: '#FFFFFF' }),
    h('circle', { cx: '17', cy: '20', r: '1.85', fill: '#FFFFFF' }),
    h('circle', { cx: '23', cy: '20', r: '1.85', fill: '#FFFFFF' }),
    h('circle', { cx: '28.5', cy: '20', r: '1.85', fill: '#FFFFFF' }),
    h('circle', { cx: '11.35', cy: '26.85', r: '1.85', fill: '#FFFFFF' }),
    h('circle', { cx: '17', cy: '26.85', r: '1.85', fill: '#FFFFFF' }),
    h('rect', { x: '21.2', y: '25.2', width: '9.1', height: '3.3', rx: '1.65', fill: '#FFFFFF' }),
  )
}

/** Outline bookmark icon matched to real Inshorts right tab proportions. */
function bookmarkIconSvg(): VNode {
  return h(
    'svg',
    { width: '36', height: '36', viewBox: '0 0 24 24', fill: 'none', style: { display: 'flex' } },
    h('path', {
      d: 'M6 4a1.8 1.8 0 0 1 1.8-1.8h8.4A1.8 1.8 0 0 1 18 4v17.2l-6-4.2-6 4.2V4z',
      stroke: '#D0D3D6',
      strokeWidth: '2.1',
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    }),
  )
}

/** Outline share icon matched to real Inshorts right tab proportions. */
function shareIconSvg(): VNode {
  return h(
    'svg',
    { width: '36', height: '36', viewBox: '0 0 24 24', fill: 'none', style: { display: 'flex' } },
    h('circle', { cx: '18', cy: '5.5', r: '2.8', stroke: '#D0D3D6', strokeWidth: '2.1' }),
    h('circle', { cx: '6', cy: '12', r: '2.8', stroke: '#D0D3D6', strokeWidth: '2.1' }),
    h('circle', { cx: '18', cy: '18.5', r: '2.8', stroke: '#D0D3D6', strokeWidth: '2.1' }),
    h('path', { d: 'M8.5 10.7l7-3.9M8.5 13.3l7 3.9', stroke: '#D0D3D6', strokeWidth: '2.1', strokeLinecap: 'round' }),
  )
}

/**
 * Renders a dark-mode Inshorts Android card PNG using pixel metrics measured directly
 * from real screenshots: unified 32px left grid, 51px/45px/31px Roboto scale, 69px body
 * line pitch, full-bleed 780px photo, smooth 40px-radius seam tabs, and 190px blurred footer.
 */
export async function renderArticleCard(a: Article, opts: CardOptions = {}): Promise<Buffer> {
  const fonts = loadFonts()
  const img = await fetchImage(a.imageUrl)
  const hasBottom = hasContextLine(a)
  const byline = buildByline(a, opts.timeZone)
  const pillLabel = (opts.brand?.trim() || 'inshorts').slice(0, 26)
  const useInshortsMark = pillLabel.toLowerCase() === 'inshorts'

  // Measured from real 1080w screenshots: image bottom sits at y=770–790
  const naturalHeight = img?.width && img?.height ? Math.round((CARD_WIDTH * img.height) / img.width) : 780
  const imageHeight = Math.max(760, Math.min(820, naturalHeight))

  const titleText = a.title.trim()
  const bodyText = (a.content ?? '').trim()
  const bottomText = hasBottom ? a.subtitle!.trim() : ''

  const contentWidth = CARD_WIDTH - PAD_LEFT - PAD_RIGHT
  const tabHeight = 76

  // Measured line pitches from real 1080w screenshot: headline ~66px, body ~69px
  const titleFontSize = 51
  const titleLineHeight = 1.29
  const bodyFontSize = 44
  const bodyLineHeight = 1.56

  const titleLines = estimateLines(titleText, 38)
  const bodyLines = estimateLines(bodyText, 44)
  const minBodyHeight =
    34 + titleLines * titleFontSize * titleLineHeight + 22 + bodyLines * bodyFontSize * bodyLineHeight + (byline ? 78 : 0) + 120

  const bottomStripHeight = hasBottom ? 190 : 0
  // Real normalized heights: 2053px with footer, 1792px without footer
  const targetMinTotal = hasBottom ? 2050 : 1792
  const totalHeight = Math.max(targetMinTotal, Math.ceil(imageHeight + minBodyHeight + bottomStripHeight))
  const bodySectionHeight = totalHeight - imageHeight - bottomStripHeight

  const bottomBgUrl = hasBottom ? await blurredBottomStrip(img?.rawBuffer ?? null, CARD_WIDTH, bottomStripHeight) : null

  const tree = h(
    'div',
    {
      style: {
        width: `${CARD_WIDTH}px`,
        height: `${totalHeight}px`,
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: '#000000',
        fontFamily: 'Roboto',
        position: 'relative',
      },
    },
    // Top image banner with symmetrical smooth curved black seam tabs
    h(
      'div',
      {
        style: {
          width: `${CARD_WIDTH}px`,
          height: `${imageHeight}px`,
          display: 'flex',
          backgroundColor: '#11161d',
          backgroundImage: img ? undefined : 'linear-gradient(135deg, #0f172a 0%, #1e293b 55%, #0a192f 100%)',
          overflow: 'hidden',
          position: 'relative',
        },
      },
      img
        ? h('img', {
            src: img.dataUrl,
            width: CARD_WIDTH,
            height: imageHeight,
            style: {
              width: `${CARD_WIDTH}px`,
              height: `${imageHeight}px`,
              objectFit: 'cover',
              objectPosition: 'center',
            },
          })
        : null,
      // Left tab aligned precisely to PAD_LEFT (32px) so icon & headline share a single Swiss axis
      h(
        'div',
        {
          style: {
            position: 'absolute',
            bottom: '0px',
            left: '0px',
            height: `${tabHeight}px`,
            display: 'flex',
            alignItems: 'center',
            backgroundColor: '#000000',
            borderTopRightRadius: '40px',
            padding: `12px 44px 4px ${PAD_LEFT}px`,
            gap: '14px',
          },
        },
        useInshortsMark
          ? inshortsIconSvg()
          : h('div', {
              style: {
                width: '14px',
                height: '14px',
                borderRadius: '4px',
                backgroundColor: '#EB4338',
                display: 'flex',
              },
            }),
        h(
          'div',
          {
            style: {
              color: '#FFFFFF',
              fontSize: '37px',
              fontWeight: 700,
              letterSpacing: '-0.015em',
              display: 'flex',
              paddingBottom: '2px',
            },
          },
          pillLabel,
        ),
      ),
      // Right tab matching height & curve symmetrically
      h(
        'div',
        {
          style: {
            position: 'absolute',
            bottom: '0px',
            right: '0px',
            height: `${tabHeight}px`,
            display: 'flex',
            alignItems: 'center',
            backgroundColor: '#000000',
            borderTopLeftRadius: '40px',
            padding: `12px ${PAD_RIGHT}px 4px 40px`,
            gap: '42px',
          },
        },
        bookmarkIconSvg(),
        shareIconSvg(),
      ),
    ),
    // Pure black main body — unified 32px left axis, generous rhythm matching real Android typography
    h(
      'div',
      {
        style: {
          width: `${CARD_WIDTH}px`,
          height: `${bodySectionHeight}px`,
          display: 'flex',
          flexDirection: 'column',
          padding: `30px ${PAD_RIGHT}px 36px ${PAD_LEFT}px`,
          backgroundColor: '#000000',
        },
      },
      h(
        'div',
        {
          style: {
            width: `${contentWidth}px`,
            color: '#FFFFFF',
            fontSize: `${titleFontSize}px`,
            fontWeight: 500,
            lineHeight: titleLineHeight,
            letterSpacing: '-0.008em',
          },
        },
        titleText,
      ),
      h(
        'div',
        {
          style: {
            width: `${contentWidth}px`,
            color: '#A1A5AA',
            fontSize: `${bodyFontSize}px`,
            fontWeight: 400,
            lineHeight: bodyLineHeight,
            marginTop: '20px',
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
                color: '#5A5D63',
                fontSize: '30px',
                fontWeight: 400,
                marginTop: '34px',
              },
            },
            byline,
          )
        : null,
    ),
    // Full-bleed edge-to-edge muted blurred footer strip (exact match to real screenshot — no floating pill corners)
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
              backgroundColor: '#10151b',
            },
          },
          bottomBgUrl
            ? h('img', {
                src: bottomBgUrl,
                width: CARD_WIDTH,
                height: bottomStripHeight,
                style: {
                  position: 'absolute',
                  top: '0px',
                  left: '0px',
                  width: `${CARD_WIDTH}px`,
                  height: `${bottomStripHeight}px`,
                  objectFit: 'cover',
                },
              })
            : null,
          // Soft dark top fade blending naturally from pure black into the blurred strip
          h('div', {
            style: {
              position: 'absolute',
              top: '0px',
              left: '0px',
              width: `${CARD_WIDTH}px`,
              height: '46px',
              display: 'flex',
              backgroundImage: 'linear-gradient(to bottom, rgba(0,0,0,0.62) 0%, rgba(0,0,0,0) 100%)',
            },
          }),
          h(
            'div',
            {
              style: {
                position: 'relative',
                display: 'flex',
                flexDirection: 'column',
                padding: '10px 52px 0px 44px',
                gap: '10px',
              },
            },
            h(
              'div',
              {
                style: {
                  width: `${CARD_WIDTH - 96}px`,
                  color: '#D4D7DA',
                  fontSize: '39px',
                  fontWeight: 400,
                  lineHeight: 1.24,
                },
              },
              bottomText,
            ),
            h(
              'div',
              {
                style: {
                  width: `${CARD_WIDTH - 96}px`,
                  color: '#7E848A',
                  fontSize: '36px',
                  fontWeight: 400,
                  lineHeight: 1.24,
                },
              },
              'Tap to know more',
            ),
          ),
        )
      : null,
  )

  const svg = await satori(tree as unknown as Parameters<typeof satori>[0], {
    width: CARD_WIDTH,
    height: totalHeight,
    fonts: [
      { name: 'Roboto', data: fonts.regular, weight: 400, style: 'normal' },
      { name: 'Roboto', data: fonts.medium, weight: 500, style: 'normal' },
      { name: 'Roboto', data: fonts.bold, weight: 700, style: 'normal' },
    ],
  })

  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: CARD_WIDTH },
  })
  return Buffer.from(resvg.render().asPng())
}
