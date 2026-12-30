import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Resvg } from '@resvg/resvg-js'
import satori from 'satori'
import { hasContextLine } from './formats.js'
import type { Article } from './types.js'

const CARD_WIDTH = 1080
const PAD_X = 46

let fontCache: { regular: Buffer; medium: Buffer; semibold: Buffer; bold: Buffer } | null = null

function loadFonts() {
  if (fontCache) return fontCache
  const candidates = [
    fileURLToPath(new URL('../../assets/fonts', import.meta.url)),
    resolve(process.cwd(), 'assets/fonts'),
  ]
  for (const dir of candidates) {
    try {
      const regular = readFileSync(resolve(dir, 'Inter-Regular.ttf'))
      const medium = readFileSync(resolve(dir, 'Inter-Medium.ttf'))
      const semibold = readFileSync(resolve(dir, 'Inter-SemiBold.ttf'))
      const bold = readFileSync(resolve(dir, 'Inter-Bold.ttf'))
      fontCache = { regular, medium, semibold, bold }
      return fontCache
    } catch {
      // try next path
    }
  }
  throw new Error('Card fonts not found in assets/fonts')
}

interface FetchedImage {
  dataUrl: string
  width: number | null
  height: number | null
}

function getImageDimensions(buf: Buffer, mime: string): { width: number; height: number } | null {
  try {
    if (mime === 'image/png' && buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
    }
    if (mime === 'image/jpeg') {
      let i = 2
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) break
        const marker = buf[i + 1]
        if (marker === 0xc0 || marker === 0xc2) {
          return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) }
        }
        if (marker === 0xd8 || marker === 0xd9 || marker === 0x01) {
          i += 2
        } else {
          i += 2 + buf.readUInt16BE(i + 2)
        }
      }
    }
    if (mime === 'image/gif' && buf.length >= 10) {
      return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) }
    }
  } catch {
    // ignore parse failures
  }
  return null
}

async function fetchImage(url: string | null | undefined): Promise<FetchedImage | null> {
  if (!url || !/^https?:\/\//i.test(url)) return null
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; inshorts-card-renderer/1.0)',
        Accept: 'image/jpeg,image/png,image/gif',
      },
      signal: AbortSignal.timeout(8_000),
    })
    if (!res.ok) return null
    const ct = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    const isJpeg = ct === 'image/jpeg' || ct === 'image/jpg' || /\.jpe?g(\?|$)/i.test(url)
    const isPng = ct === 'image/png' || /\.png(\?|$)/i.test(url)
    const isGif = ct === 'image/gif' || /\.gif(\?|$)/i.test(url)
    if (ct === 'image/webp' || (!isJpeg && !isPng && !isGif)) return null
    const mime = isPng ? 'image/png' : isGif ? 'image/gif' : 'image/jpeg'
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length < 512) return null
    const dims = getImageDimensions(buf, mime)
    return {
      dataUrl: `data:${mime};base64,${buf.toString('base64')}`,
      width: dims?.width ?? null,
      height: dims?.height ?? null,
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

/** Word-wrap line estimator tuned for Inter metrics at a given width & font size. */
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

/** Crisp Inshorts-style coral-red rounded square icon mark with white offset bars. */
function inshortsIconSvg(): VNode {
  return h(
    'svg',
    { width: '36', height: '36', viewBox: '0 0 36 36', fill: 'none', style: { display: 'flex' } },
    h('rect', { width: '36', height: '36', rx: '8', fill: '#E53935' }),
    h('rect', { x: '7', y: '9', width: '5', height: '5', rx: '1.5', fill: '#FFFFFF' }),
    h('rect', { x: '15', y: '9', width: '14', height: '5', rx: '1.5', fill: '#FFFFFF' }),
    h('rect', { x: '7', y: '17', width: '14', height: '5', rx: '1.5', fill: '#FFFFFF' }),
    h('rect', { x: '24', y: '17', width: '5', height: '5', rx: '1.5', fill: '#FFFFFF' }),
    h('rect', { x: '7', y: '25', width: '5', height: '5', rx: '1.5', fill: '#FFFFFF' }),
    h('rect', { x: '15', y: '25', width: '14', height: '5', rx: '1.5', fill: '#FFFFFF' }),
  )
}

/**
 * Renders a pixel-accurate, dark-mode Inshorts-style portrait card as a PNG buffer,
 * suitable for posting as a clean captionless photo in a Telegram channel.
 */
export async function renderArticleCard(a: Article, opts: CardOptions = {}): Promise<Buffer> {
  const fonts = loadFonts()
  const img = await fetchImage(a.imageUrl)
  const hasBottom = hasContextLine(a)
  const byline = buildByline(a, opts.timeZone)
  const pillLabel = (opts.brand?.trim() || 'inshorts').slice(0, 26)
  const useInshortsMark = pillLabel.toLowerCase() === 'inshorts'

  // Match the real photo's aspect ratio cleanly (no stretched or harshly cropped infographics).
  const naturalHeight = img?.width && img?.height ? Math.round((CARD_WIDTH * img.height) / img.width) : 720
  const imageHeight = Math.max(580, Math.min(820, naturalHeight))

  const titleText = a.title.trim()
  const bodyText = (a.content ?? '').trim()
  const bottomText = hasBottom ? a.subtitle!.trim() : ''

  const contentWidth = CARD_WIDTH - PAD_X * 2

  // Precise height sizing so there is never an awkward blank gap above the bottom context strip.
  const tabHeight = 62
  const titleLines = estimateLines(titleText, 40)
  const bodyLines = estimateLines(bodyText, 54)
  const bottomLines = hasBottom ? estimateLines(bottomText, 58) : 0

  const titleFontSize = 48
  const titleLineHeight = 1.24
  const bodyFontSize = 36
  const bodyLineHeight = 1.48

  const titleHeight = titleLines * titleFontSize * titleLineHeight
  const bodyHeight = bodyLines * bodyFontSize * bodyLineHeight
  const bylineHeight = byline ? 34 + 24 : 0
  const textAreaTopPad = 32
  const textAreaBottomPad = hasBottom ? 44 : 58
  const contentHeight = textAreaTopPad + titleHeight + 22 + bodyHeight + bylineHeight + textAreaBottomPad
  const bottomStripHeight = hasBottom ? Math.max(108, 46 + bottomLines * 42) : 0

  // Seamless card height matched snugly to real content.
  const bodySectionHeight = Math.ceil(contentHeight + 12)
  const totalHeight = imageHeight + bodySectionHeight + bottomStripHeight

  const tree = h(
    'div',
    {
      style: {
        width: `${CARD_WIDTH}px`,
        height: `${totalHeight}px`,
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: '#000000',
        fontFamily: 'Inter',
        position: 'relative',
      },
    },
    // Top image banner — sharp horizontal seam into pure black, with the inshorts tab anchored cleanly at bottom-left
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
            borderTopRightRadius: '18px',
            padding: '10px 28px 6px 40px',
            gap: '12px',
          },
        },
        useInshortsMark
          ? inshortsIconSvg()
          : h('div', {
              style: {
                width: '14px',
                height: '14px',
                borderRadius: '4px',
                backgroundColor: '#E53935',
                display: 'flex',
              },
            }),
        h(
          'div',
          {
            style: {
              color: '#FFFFFF',
              fontSize: '33px',
              fontWeight: 700,
              letterSpacing: '-0.025em',
              display: 'flex',
              paddingBottom: '2px',
            },
          },
          pillLabel,
        ),
      ),
    ),
    // Main pure-black card body
    h(
      'div',
      {
        style: {
          width: `${CARD_WIDTH}px`,
          height: `${bodySectionHeight}px`,
          display: 'flex',
          flexDirection: 'column',
          padding: `${textAreaTopPad}px ${PAD_X}px ${textAreaBottomPad}px ${PAD_X}px`,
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
            fontWeight: 600,
            lineHeight: titleLineHeight,
            letterSpacing: '-0.02em',
          },
        },
        titleText,
      ),
      h(
        'div',
        {
          style: {
            width: `${contentWidth}px`,
            color: '#C9CDD2',
            fontSize: `${bodyFontSize}px`,
            fontWeight: 400,
            lineHeight: bodyLineHeight,
            marginTop: '22px',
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
                color: '#73767E',
                fontSize: '25px',
                fontWeight: 400,
                marginTop: '24px',
              },
            },
            byline,
          )
        : null,
    ),
    // Optional subtle dark context strip (only when a real non-promo subtitle exists)
    hasBottom
      ? h(
          'div',
          {
            style: {
              width: `${CARD_WIDTH}px`,
              height: `${bottomStripHeight}px`,
              display: 'flex',
              alignItems: 'center',
              padding: `0px ${PAD_X}px`,
              backgroundColor: '#12181F',
              borderTop: '1px solid #222B35',
            },
          },
          h(
            'div',
            {
              style: {
                width: `${contentWidth}px`,
                color: '#EBEDF0',
                fontSize: '30px',
                fontWeight: 400,
                lineHeight: 1.36,
              },
            },
            bottomText,
          ),
        )
      : null,
  )

  const svg = await satori(tree as unknown as Parameters<typeof satori>[0], {
    width: CARD_WIDTH,
    height: totalHeight,
    fonts: [
      { name: 'Inter', data: fonts.regular, weight: 400, style: 'normal' },
      { name: 'Inter', data: fonts.medium, weight: 500, style: 'normal' },
      { name: 'Inter', data: fonts.semibold, weight: 600, style: 'normal' },
      { name: 'Inter', data: fonts.bold, weight: 700, style: 'normal' },
    ],
  })

  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: CARD_WIDTH },
  })
  return Buffer.from(resvg.render().asPng())
}
