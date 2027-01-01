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
 * - Real Roboto Light (300) body / Medium (500) headline / Bold (700) wordmark
 * - True floating stadium pills (inshorts + save/share) composited 50/50 across the photo seam via sharp
 * - Compact 1080×1640–1700 proportion so Telegram's 1280px preview keeps sharp ~830px text width
 */
const CARD_WIDTH = 1080
const PAD_LEFT = 36
const PAD_RIGHT = 40
const PILL_HEIGHT = 76
const PILL_HALF = PILL_HEIGHT / 2
const PILL_INSET = 16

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
  return Buffer.from(new Resvg(svg, { fitTo: { mode: 'width', value: width } }).render().asPng())
}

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

function bookmarkIconSvg(): VNode {
  return h(
    'svg',
    { width: '36', height: '36', viewBox: '0 0 24 24', fill: 'none', style: { display: 'flex' } },
    h('path', {
      d: 'M6 4a1.8 1.8 0 0 1 1.8-1.8h8.4A1.8 1.8 0 0 1 18 4v17.2l-6-4.2-6 4.2V4z',
      stroke: '#C9CDD2',
      strokeWidth: '2.2',
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    }),
  )
}

function shareIconSvg(): VNode {
  return h(
    'svg',
    { width: '36', height: '36', viewBox: '0 0 24 24', fill: 'none', style: { display: 'flex' } },
    h('circle', { cx: '18', cy: '5.5', r: '2.85', stroke: '#C9CDD2', strokeWidth: '2.2' }),
    h('circle', { cx: '6', cy: '12', r: '2.85', stroke: '#C9CDD2', strokeWidth: '2.2' }),
    h('circle', { cx: '18', cy: '18.5', r: '2.85', stroke: '#C9CDD2', strokeWidth: '2.2' }),
    h('path', { d: 'M8.5 10.7l7-3.9M8.5 13.3l7 3.9', stroke: '#C9CDD2', strokeWidth: '2.2', strokeLinecap: 'round' }),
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
  const titleFontSize = 52
  const titleLineHeight = 1.26
  const bodyFontSize = 44
  const bodyLineHeight = 1.48

  const titleLines = estimateLines(titleText, 38)
  const bodyLines = estimateLines(bodyText, 44)
  const bottomLines = hasBottom ? estimateLines(bottomText, 48) : 0

  // Leave lower half of floating seam pill (38px) + 26px clean breathing room before headline
  const topPad = PILL_HALF + 26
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
  const lowerHeight = bodySectionHeight + bottomStripHeight
  const totalHeight = imageHeight + lowerHeight

  // 1. Top photo buffer (any input format including WebP/AVIF handled cleanly by sharp)
  const photoBuf = img
    ? await sharp(img.rawBuffer).flatten({ background: '#11161d' }).resize(CARD_WIDTH, imageHeight, { fit: 'cover', position: 'center' }).png().toBuffer()
    : await sharp({
        create: { width: CARD_WIDTH, height: imageHeight, channels: 4, background: { r: 17, g: 22, b: 29, alpha: 1 } },
      })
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
                padding: `0px ${PAD_RIGHT}px 0px ${PAD_LEFT}px`,
                gap: '10px',
              },
            },
            h('div', { style: { width: `${contentWidth}px`, color: '#ECEEEF', fontSize: '39px', fontWeight: 400, lineHeight: 1.24 } }, bottomText),
            h('div', { style: { width: `${contentWidth}px`, color: '#BAC0C7', fontSize: '35px', fontWeight: 300, lineHeight: 1.24 } }, 'Tap to know more'),
          ),
        )
      : null,
  )

  // 3. Two true floating stadium pills (transparent corners, 50/50 centered on seam via sharp.composite)
  const leftPillW = useInshortsMark ? 270 : Math.min(340, Math.max(200, 96 + pillLabel.length * 19))
  const leftPillNode = h(
    'div',
    {
      style: {
        width: `${leftPillW}px`,
        height: `${PILL_HEIGHT}px`,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#000000',
        borderRadius: `${PILL_HALF}px`,
        gap: '13px',
        fontFamily: 'Roboto',
      },
    },
    useInshortsMark
      ? h('img', { src: assets.iconDataUrl, width: 44, height: 44, style: { width: '44px', height: '44px', display: 'flex' } })
      : h('div', { style: { width: '14px', height: '14px', borderRadius: '4px', backgroundColor: '#E83E34', display: 'flex' } }),
    h('div', { style: { color: '#FFFFFF', fontSize: '37px', fontWeight: 700, letterSpacing: '-0.015em', display: 'flex', paddingBottom: '2px' } }, pillLabel),
  )

  const rightPillW = 204
  const rightPillNode = h(
    'div',
    {
      style: {
        width: `${rightPillW}px`,
        height: `${PILL_HEIGHT}px`,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#000000',
        borderRadius: `${PILL_HALF}px`,
        gap: '46px',
      },
    },
    bookmarkIconSvg(),
    shareIconSvg(),
  )

  const [lowerBuf, leftPillBuf, rightPillBuf] = await Promise.all([
    renderSatoriPng(lowerNode, CARD_WIDTH, lowerHeight, assets),
    renderSatoriPng(leftPillNode, leftPillW, PILL_HEIGHT, assets),
    renderSatoriPng(rightPillNode, rightPillW, PILL_HEIGHT, assets),
  ])

  const pillTop = imageHeight - PILL_HALF
  return sharp({
    create: { width: CARD_WIDTH, height: totalHeight, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } },
  })
    .composite([
      { input: photoBuf, left: 0, top: 0 },
      { input: lowerBuf, left: 0, top: imageHeight },
      { input: leftPillBuf, left: PILL_INSET, top: pillTop },
      { input: rightPillBuf, left: CARD_WIDTH - PILL_INSET - rightPillW, top: pillTop },
    ])
    .png()
    .toBuffer()
}
