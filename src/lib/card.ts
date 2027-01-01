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

/** Builds a real blurred, darkened photo strip matching the Inshorts app footer. */
async function blurredBottomStrip(rawBuffer: Buffer | null, width: number, height: number): Promise<string | null> {
  if (!rawBuffer) return null
  try {
    const png = await sharp(rawBuffer)
      .resize(width, height, { fit: 'cover', position: 'center' })
      .blur(38)
      .modulate({ brightness: 0.36, saturation: 1.3 })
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

/** Crisp Inshorts coral-red rounded square icon mark. */
function inshortsIconSvg(): VNode {
  return h(
    'svg',
    { width: '38', height: '38', viewBox: '0 0 38 38', fill: 'none', style: { display: 'flex' } },
    h('rect', { width: '38', height: '38', rx: '8', fill: '#E8423A' }),
    h('rect', { x: '7', y: '9', width: '5', height: '5', rx: '1.5', fill: '#FFFFFF' }),
    h('rect', { x: '15', y: '9', width: '16', height: '5', rx: '1.5', fill: '#FFFFFF' }),
    h('rect', { x: '7', y: '17', width: '16', height: '5', rx: '1.5', fill: '#FFFFFF' }),
    h('rect', { x: '26', y: '17', width: '5', height: '5', rx: '1.5', fill: '#FFFFFF' }),
    h('rect', { x: '7', y: '25', width: '5', height: '5', rx: '1.5', fill: '#FFFFFF' }),
    h('rect', { x: '15', y: '25', width: '16', height: '5', rx: '1.5', fill: '#FFFFFF' }),
  )
}

/** Outline bookmark icon matching the real Inshorts card right tab. */
function bookmarkIconSvg(): VNode {
  return h(
    'svg',
    { width: '34', height: '34', viewBox: '0 0 24 24', fill: 'none', style: { display: 'flex' } },
    h('path', {
      d: 'M6 4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v17l-6-4-6 4V4z',
      stroke: '#E8EAED',
      strokeWidth: '1.9',
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    }),
  )
}

/** Outline share icon matching the real Inshorts card right tab. */
function shareIconSvg(): VNode {
  return h(
    'svg',
    { width: '34', height: '34', viewBox: '0 0 24 24', fill: 'none', style: { display: 'flex' } },
    h('circle', { cx: '18', cy: '5', r: '2.6', stroke: '#E8EAED', strokeWidth: '1.9' }),
    h('circle', { cx: '6', cy: '12', r: '2.6', stroke: '#E8EAED', strokeWidth: '1.9' }),
    h('circle', { cx: '18', cy: '19', r: '2.6', stroke: '#E8EAED', strokeWidth: '1.9' }),
    h('path', { d: 'M8.4 10.7l7.2-4.4M8.4 13.3l7.2 4.4', stroke: '#E8EAED', strokeWidth: '1.9', strokeLinecap: 'round' }),
  )
}

/**
 * Renders a faithful dark-mode Inshorts mobile card PNG matching real app screenshots:
 * tall vertical silhouette, symmetrical seam tabs, crisp 47px/41px typography,
 * pure #000000 body with natural breathing room, and photo-blurred tinted bottom bar.
 */
export async function renderArticleCard(a: Article, opts: CardOptions = {}): Promise<Buffer> {
  const fonts = loadFonts()
  const img = await fetchImage(a.imageUrl)
  const hasBottom = hasContextLine(a)
  const byline = buildByline(a, opts.timeZone)
  const pillLabel = (opts.brand?.trim() || 'inshorts').slice(0, 26)
  const useInshortsMark = pillLabel.toLowerCase() === 'inshorts'

  // Authentic mobile card photo proportion (~41-44% of card height)
  const naturalHeight = img?.width && img?.height ? Math.round((CARD_WIDTH * img.height) / img.width) : 780
  const imageHeight = Math.max(740, Math.min(840, naturalHeight))

  const titleText = a.title.trim()
  const bodyText = (a.content ?? '').trim()
  const bottomText = hasBottom ? a.subtitle!.trim() : ''

  const contentWidth = CARD_WIDTH - PAD_X * 2
  const tabHeight = 68

  const titleFontSize = 48
  const titleLineHeight = 1.26
  const bodyFontSize = 41
  const bodyLineHeight = 1.50

  const titleLines = estimateLines(titleText, 38)
  const bodyLines = estimateLines(bodyText, 44)
  const minBodyHeight = titleLines * titleFontSize * titleLineHeight + 20 + bodyLines * bodyFontSize * bodyLineHeight + (byline ? 64 : 0) + 120

  const bottomStripHeight = hasBottom ? 156 : 0
  // Match real tall phone card silhouette (1080×1840–2000) with natural black space under the byline
  const targetMinTotal = hasBottom ? 1940 : 1780
  const totalHeight = Math.max(targetMinTotal, Math.ceil(imageHeight + minBodyHeight + bottomStripHeight))
  const bodySectionHeight = totalHeight - imageHeight - bottomStripHeight

  // Pre-render real photo-tinted blurred background for the bottom strip when present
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
        fontFamily: 'Inter',
        position: 'relative',
      },
    },
    // Top image banner with symmetrical left (inshorts) + right (bookmark & share) black seam tabs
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
      // Left seamless black tab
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
            borderTopRightRadius: '26px',
            padding: '12px 34px 4px 36px',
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
                backgroundColor: '#E8423A',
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
              letterSpacing: '-0.025em',
              display: 'flex',
              paddingBottom: '2px',
            },
          },
          pillLabel,
        ),
      ),
      // Right seamless black tab (bookmark + share outline icons)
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
            borderTopLeftRadius: '26px',
            padding: '12px 36px 4px 32px',
            gap: '34px',
          },
        },
        bookmarkIconSvg(),
        shareIconSvg(),
      ),
    ),
    // Pure black main body with generous bottom breathing room (exact match to real app screenshots)
    h(
      'div',
      {
        style: {
          width: `${CARD_WIDTH}px`,
          height: `${bodySectionHeight}px`,
          display: 'flex',
          flexDirection: 'column',
          padding: `22px ${PAD_X}px 40px ${PAD_X}px`,
          backgroundColor: '#000000',
        },
      },
      h(
        'div',
        {
          style: {
            width: `${contentWidth}px`,
            color: '#F5F6F7',
            fontSize: `${titleFontSize}px`,
            fontWeight: 600,
            lineHeight: titleLineHeight,
            letterSpacing: '-0.015em',
          },
        },
        titleText,
      ),
      h(
        'div',
        {
          style: {
            width: `${contentWidth}px`,
            color: '#B8BABC',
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
                color: '#6C6F75',
                fontSize: '28px',
                fontWeight: 400,
                marginTop: '24px',
              },
            },
            byline,
          )
        : null,
    ),
    // Bottom blurred tinted strip (matching the exact 2-line footer in Inshorts dark-mode screenshots)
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
              backgroundColor: '#0d1216',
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
          h(
            'div',
            {
              style: {
                position: 'relative',
                display: 'flex',
                flexDirection: 'column',
                padding: `0px ${PAD_X}px`,
                gap: '6px',
              },
            },
            h(
              'div',
              {
                style: {
                  width: `${contentWidth}px`,
                  color: '#DADDE0',
                  fontSize: '33px',
                  fontWeight: 400,
                  lineHeight: 1.28,
                },
              },
              bottomText,
            ),
            h(
              'div',
              {
                style: {
                  width: `${contentWidth}px`,
                  color: '#9A9EA4',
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
