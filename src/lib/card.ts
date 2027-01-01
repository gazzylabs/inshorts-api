import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Resvg } from '@resvg/resvg-js'
import satori from 'satori'
import sharp from 'sharp'
import { hasContextLine } from './formats.js'
import type { Article } from './types.js'

const CARD_WIDTH = 1080
const PAD_X = 46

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

/** Builds a real blurred, softly darkened photo strip matching the Inshorts app footer. */
async function blurredBottomStrip(rawBuffer: Buffer | null, width: number, height: number): Promise<string | null> {
  if (!rawBuffer) return null
  try {
    const png = await sharp(rawBuffer)
      .resize(width, height, { fit: 'cover', position: 'center' })
      .blur(65)
      .modulate({ brightness: 0.34, saturation: 1.35 })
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
    { width: '40', height: '40', viewBox: '0 0 40 40', fill: 'none', style: { display: 'flex' } },
    h('rect', { width: '40', height: '40', rx: '9', fill: '#ED453B' }),
    // Row 1: short pill + two crisp dots
    h('rect', { x: '9.5', y: '11.5', width: '9', height: '3.2', rx: '1.6', fill: '#FFFFFF' }),
    h('circle', { cx: '23', cy: '13.1', r: '1.8', fill: '#FFFFFF' }),
    h('circle', { cx: '28.5', cy: '13.1', r: '1.8', fill: '#FFFFFF' }),
    // Row 2: dot + dot + dot + dot
    h('circle', { cx: '11.3', cy: '20', r: '1.8', fill: '#FFFFFF' }),
    h('circle', { cx: '17', cy: '20', r: '1.8', fill: '#FFFFFF' }),
    h('circle', { cx: '23', cy: '20', r: '1.8', fill: '#FFFFFF' }),
    h('circle', { cx: '28.5', cy: '20', r: '1.8', fill: '#FFFFFF' }),
    // Row 3: dot + dot + short pill
    h('circle', { cx: '11.3', cy: '26.9', r: '1.8', fill: '#FFFFFF' }),
    h('circle', { cx: '17', cy: '26.9', r: '1.8', fill: '#FFFFFF' }),
    h('rect', { x: '21.2', y: '25.3', width: '9.1', height: '3.2', rx: '1.6', fill: '#FFFFFF' }),
  )
}

/** Outline bookmark icon matched to the real Inshorts right tab (softer gray, crisp stroke). */
function bookmarkIconSvg(): VNode {
  return h(
    'svg',
    { width: '32', height: '32', viewBox: '0 0 24 24', fill: 'none', style: { display: 'flex' } },
    h('path', {
      d: 'M6 4a1.8 1.8 0 0 1 1.8-1.8h8.4A1.8 1.8 0 0 1 18 4v17.2l-6-4.2-6 4.2V4z',
      stroke: '#C8CBCE',
      strokeWidth: '2.1',
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    }),
  )
}

/** Outline share icon matched to the real Inshorts right tab. */
function shareIconSvg(): VNode {
  return h(
    'svg',
    { width: '32', height: '32', viewBox: '0 0 24 24', fill: 'none', style: { display: 'flex' } },
    h('circle', { cx: '18', cy: '5.5', r: '2.8', stroke: '#C8CBCE', strokeWidth: '2.1' }),
    h('circle', { cx: '6', cy: '12', r: '2.8', stroke: '#C8CBCE', strokeWidth: '2.1' }),
    h('circle', { cx: '18', cy: '18.5', r: '2.8', stroke: '#C8CBCE', strokeWidth: '2.1' }),
    h('path', { d: 'M8.5 10.7l7-3.9M8.5 13.3l7 3.9', stroke: '#C8CBCE', strokeWidth: '2.1', strokeLinecap: 'round' }),
  )
}

/**
 * Renders a faithful dark-mode Inshorts Android card PNG measured directly from
 * real app screenshots: Roboto typography, smooth half-pill seam tabs, crisp dot-grid
 * inshorts mark, authentic 1080×1800–2000 proportion, and photo-blurred rounded footer.
 */
export async function renderArticleCard(a: Article, opts: CardOptions = {}): Promise<Buffer> {
  const fonts = loadFonts()
  const img = await fetchImage(a.imageUrl)
  const hasBottom = hasContextLine(a)
  const byline = buildByline(a, opts.timeZone)
  const pillLabel = (opts.brand?.trim() || 'inshorts').slice(0, 26)
  const useInshortsMark = pillLabel.toLowerCase() === 'inshorts'

  // Measured from uploaded screenshots: photo spans ~38-43.5% of tall card (740–810px at 1080w)
  const naturalHeight = img?.width && img?.height ? Math.round((CARD_WIDTH * img.height) / img.width) : 780
  const imageHeight = Math.max(720, Math.min(820, naturalHeight))

  const titleText = a.title.trim()
  const bodyText = (a.content ?? '').trim()
  const bottomText = hasBottom ? a.subtitle!.trim() : ''

  const contentWidth = CARD_WIDTH - PAD_X * 2
  const tabHeight = 62

  // Measured against Roboto metrics in real screenshots
  const titleFontSize = 46
  const titleLineHeight = 1.28
  const bodyFontSize = 39
  const bodyLineHeight = 1.50

  const titleLines = estimateLines(titleText, 40)
  const bodyLines = estimateLines(bodyText, 47)
  const minBodyHeight =
    titleLines * titleFontSize * titleLineHeight + 20 + bodyLines * bodyFontSize * bodyLineHeight + (byline ? 62 : 0) + 120

  const bottomStripHeight = hasBottom ? 168 : 0
  // Tall vertical mobile silhouette matching 1052×2000 and 1079×1792 screenshots
  const targetMinTotal = hasBottom ? 1980 : 1790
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
    // Top image banner with smooth curved black seam tabs (left: inshorts, right: bookmark + share)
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
      // Left smooth half-pill tab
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
            borderTopRightRadius: '34px',
            padding: '10px 38px 4px 36px',
            gap: '13px',
          },
        },
        useInshortsMark
          ? inshortsIconSvg()
          : h('div', {
              style: {
                width: '14px',
                height: '14px',
                borderRadius: '4px',
                backgroundColor: '#ED453B',
                display: 'flex',
              },
            }),
        h(
          'div',
          {
            style: {
              color: '#FFFFFF',
              fontSize: '34px',
              fontWeight: 700,
              letterSpacing: '-0.015em',
              display: 'flex',
              paddingBottom: '2px',
            },
          },
          pillLabel,
        ),
      ),
      // Right smooth half-pill tab (bookmark + share)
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
            borderTopLeftRadius: '34px',
            padding: '10px 36px 4px 36px',
            gap: '34px',
          },
        },
        bookmarkIconSvg(),
        shareIconSvg(),
      ),
    ),
    // Pure black main body
    h(
      'div',
      {
        style: {
          width: `${CARD_WIDTH}px`,
          height: `${bodySectionHeight}px`,
          display: 'flex',
          flexDirection: 'column',
          padding: `18px ${PAD_X}px 36px ${PAD_X}px`,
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
            letterSpacing: '-0.01em',
          },
        },
        titleText,
      ),
      h(
        'div',
        {
          style: {
            width: `${contentWidth}px`,
            color: '#A5A7AB',
            fontSize: `${bodyFontSize}px`,
            fontWeight: 400,
            lineHeight: bodyLineHeight,
            marginTop: '18px',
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
                color: '#5C5F66',
                fontSize: '27px',
                fontWeight: 400,
                marginTop: '24px',
              },
            },
            byline,
          )
        : null,
    ),
    // Bottom softly rounded blurred tinted strip (exact match to real Inshorts screenshots)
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
              backgroundColor: '#0e1318',
              borderTopLeftRadius: '26px',
              borderTopRightRadius: '26px',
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
          // Subtle top dark feather so the rounded strip blends naturally out of pure black
          h('div', {
            style: {
              position: 'absolute',
              top: '0px',
              left: '0px',
              width: `${CARD_WIDTH}px`,
              height: '36px',
              display: 'flex',
              backgroundImage: 'linear-gradient(to bottom, rgba(0,0,0,0.48) 0%, rgba(0,0,0,0) 100%)',
            },
          }),
          h(
            'div',
            {
              style: {
                position: 'relative',
                display: 'flex',
                flexDirection: 'column',
                padding: `0px 52px`,
                gap: '8px',
              },
            },
            h(
              'div',
              {
                style: {
                  width: `${CARD_WIDTH - 104}px`,
                  color: '#D8DADC',
                  fontSize: '33px',
                  fontWeight: 500,
                  lineHeight: 1.25,
                },
              },
              bottomText,
            ),
            h(
              'div',
              {
                style: {
                  width: `${CARD_WIDTH - 104}px`,
                  color: '#8E9296',
                  fontSize: '30px',
                  fontWeight: 400,
                  lineHeight: 1.25,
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
