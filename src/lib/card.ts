import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Resvg } from '@resvg/resvg-js'
import satori from 'satori'
import sharp from 'sharp'
import { hasContextLine } from './formats.js'
import type { Article } from './types.js'

/**
 * Designed for crisp legibility BOTH at native 1080px AND after Telegram sendPhoto's
 * 1280px max-side downscale + JPEG recompression (eliminates the dead black void that
 * previously forced 1080×2050 down to 674×1280).
 */
const CARD_WIDTH = 1080
const PAD_LEFT = 36
const PAD_RIGHT = 40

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
    const meta = await sharp(rawBuffer).metadata()
    const jpegBuf = await sharp(rawBuffer).flatten({ background: '#11161d' }).jpeg({ quality: 94, chromaSubsampling: '4:4:4' }).toBuffer()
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

/** Darker muted blurred photo footer so white/gray text stays crisp even after JPEG compression. */
async function blurredBottomStrip(rawBuffer: Buffer | null, width: number, height: number): Promise<string | null> {
  if (!rawBuffer) return null
  try {
    const png = await sharp(rawBuffer)
      .resize(width, height, { fit: 'cover', position: 'center' })
      .blur(58)
      .modulate({ brightness: 0.28, saturation: 0.9 })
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

/** Official Inshorts app squircle icon loaded from assets/inshorts-icon.png. */
function inshortsIconImg(iconDataUrl: string): VNode {
  return h('img', {
    src: iconDataUrl,
    width: 44,
    height: 44,
    style: { width: '44px', height: '44px', display: 'flex' },
  })
}

/** Crisp outline bookmark icon with slightly heavier stroke so it survives Telegram downscaling. */
function bookmarkIconSvg(): VNode {
  return h(
    'svg',
    { width: '36', height: '36', viewBox: '0 0 24 24', fill: 'none', style: { display: 'flex' } },
    h('path', {
      d: 'M6 4a1.8 1.8 0 0 1 1.8-1.8h8.4A1.8 1.8 0 0 1 18 4v17.2l-6-4.2-6 4.2V4z',
      stroke: '#E2E5E9',
      strokeWidth: '2.25',
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    }),
  )
}

/** Crisp outline share icon sized to stay razor sharp after Telegram downscaling. */
function shareIconSvg(): VNode {
  return h(
    'svg',
    { width: '36', height: '36', viewBox: '0 0 24 24', fill: 'none', style: { display: 'flex' } },
    h('circle', { cx: '18', cy: '5.5', r: '2.85', stroke: '#E2E5E9', strokeWidth: '2.25' }),
    h('circle', { cx: '6', cy: '12', r: '2.85', stroke: '#E2E5E9', strokeWidth: '2.25' }),
    h('circle', { cx: '18', cy: '18.5', r: '2.85', stroke: '#E2E5E9', strokeWidth: '2.25' }),
    h('path', { d: 'M8.5 10.7l7-3.9M8.5 13.3l7 3.9', stroke: '#E2E5E9', strokeWidth: '2.25', strokeLinecap: 'round' }),
  )
}

/**
 * Renders a crisp, dark-mode Inshorts card PNG tuned for maximum legibility inside Telegram:
 * compact vertical proportions (no dead 400px black void), high-contrast WCAG-passing Roboto
 * typography, unified 36px left axis, smooth curved seam tabs, and full-bleed blurred footer.
 */
export async function renderArticleCard(a: Article, opts: CardOptions = {}): Promise<Buffer> {
  const assets = loadAssets()
  const img = await fetchImage(a.imageUrl)
  const hasBottom = hasContextLine(a)
  const byline = buildByline(a, opts.timeZone)
  const pillLabel = (opts.brand?.trim() || 'inshorts').slice(0, 26)
  const useInshortsMark = pillLabel.toLowerCase() === 'inshorts'

  // Balanced photo height (~600–690px) keeps aspect ratio crisp while letting Telegram preserve ~860–920px width
  const naturalHeight = img?.width && img?.height ? Math.round((CARD_WIDTH * img.height) / img.width) : 640
  const imageHeight = Math.max(590, Math.min(680, naturalHeight))

  const titleText = a.title.trim()
  const bodyText = (a.content ?? '').trim()
  const bottomText = hasBottom ? a.subtitle!.trim() : ''

  const contentWidth = CARD_WIDTH - PAD_LEFT - PAD_RIGHT
  const tabHeight = 76

  const titleFontSize = 52
  const titleLineHeight = 1.26
  const bodyFontSize = 44
  const bodyLineHeight = 1.48

  const titleLines = estimateLines(titleText, 38)
  const bodyLines = estimateLines(bodyText, 44)
  const bottomLines = hasBottom ? estimateLines(bottomText, 48) : 0

  const topPad = 28
  const titleToBodyGap = 18
  const bodyToBylineGap = 28
  const bottomPad = hasBottom ? 44 : 52

  const bodySectionHeight = Math.ceil(
    topPad +
      titleLines * titleFontSize * titleLineHeight +
      titleToBodyGap +
      bodyLines * bodyFontSize * bodyLineHeight +
      (byline ? bodyToBylineGap + 38 : 0) +
      bottomPad,
  )

  const bottomStripHeight = hasBottom ? Math.max(166, 98 + bottomLines * 46) : 0
  const totalHeight = imageHeight + bodySectionHeight + bottomStripHeight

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
    // Top image banner with symmetrical smooth curved seam tabs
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
      // Left tab aligned precisely to PAD_LEFT (36px)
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
          ? inshortsIconImg(assets.iconDataUrl)
          : h('div', {
              style: {
                width: '14px',
                height: '14px',
                borderRadius: '4px',
                backgroundColor: '#E83E34',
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
    // Pure black body with WCAG-friendly contrast so Telegram JPEG compression stays razor legible
    h(
      'div',
      {
        style: {
          width: `${CARD_WIDTH}px`,
          height: `${bodySectionHeight}px`,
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
            color: '#FFFFFF',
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
            color: '#D2D5DA',
            fontSize: `${bodyFontSize}px`,
            fontWeight: 300,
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
                color: '#92979F',
                fontSize: '31px',
                fontWeight: 300,
                marginTop: `${bodyToBylineGap}px`,
              },
            },
            byline,
          )
        : null,
    ),
    // Full-bleed edge-to-edge darkened blurred footer with high-contrast legible copy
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
                padding: `0px ${PAD_RIGHT}px 0px ${PAD_LEFT}px`,
                gap: '10px',
              },
            },
            h(
              'div',
              {
                style: {
                  width: `${contentWidth}px`,
                  color: '#ECEEEF',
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
                  width: `${contentWidth}px`,
                  color: '#BAC0C7',
                  fontSize: '35px',
                  fontWeight: 300,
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
      { name: 'Roboto', data: assets.light, weight: 300, style: 'normal' },
      { name: 'Roboto', data: assets.regular, weight: 400, style: 'normal' },
      { name: 'Roboto', data: assets.medium, weight: 500, style: 'normal' },
      { name: 'Roboto', data: assets.bold, weight: 700, style: 'normal' },
    ],
  })

  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: CARD_WIDTH },
  })
  return Buffer.from(resvg.render().asPng())
}
