import app from '@adonisjs/core/services/app'
import logger from '@adonisjs/core/services/logger'
import { createCanvas, GlobalFonts } from '@napi-rs/canvas'
import { Chart, registerables, type ChartConfiguration, type Plugin } from 'chart.js'
import { ChartTheme } from '#charts/theme'
import type { FileAttachment } from '#types/messages'

export interface RenderOptions {
  width?: number
  height?: number
}

let ready = false

/**
 * Initialisation unique : composants Chart.js, police embarquée (l'image
 * Alpine n'a aucune police système) et thème par défaut.
 */
function setup() {
  if (ready) return
  Chart.register(...registerables)
  GlobalFonts.registerFromPath(app.makePath('resources/fonts/Inter.ttf'), ChartTheme.font)
  Chart.defaults.font.family = ChartTheme.font
  Chart.defaults.font.size = 15
  Chart.defaults.color = ChartTheme.text
  Chart.defaults.borderColor = ChartTheme.grid
  ready = true
}

/** Fond opaque, assorti aux embeds Discord (voir ChartTheme). */
const background: Plugin = {
  id: 'background',
  beforeDraw(chart) {
    const { ctx, width, height } = chart
    ctx.save()
    ctx.fillStyle = ChartTheme.background
    ctx.fillRect(0, 0, width, height)
    ctx.restore()
  },
}

/**
 * Dessine un graphique Chart.js côté serveur et renvoie un PNG.
 */
export async function renderChart(
  config: ChartConfiguration,
  { width = 1000, height = 500 }: RenderOptions = {}
): Promise<Buffer> {
  setup()
  const canvas = createCanvas(width, height)
  // Le canvas de @napi-rs/canvas imite celui du navigateur (types DOM absents ici).
  const chart = new Chart(canvas as unknown as ConstructorParameters<typeof Chart>[0], {
    ...config,
    options: {
      ...config.options,
      responsive: false,
      animation: false,
      devicePixelRatio: 1,
      layout: { padding: 20, ...config.options?.layout },
    },
    plugins: [background, ...(config.plugins ?? [])],
  })
  try {
    return await canvas.encode('png')
  } finally {
    chart.destroy()
  }
}

/**
 * Comme `renderChart`, mais n'échoue jamais : un graphique raté ne doit pas
 * empêcher l'envoi du message texte. `null` si pas de données ou erreur.
 */
export async function chartAttachment(
  name: string,
  config: ChartConfiguration | null,
  options?: RenderOptions
): Promise<FileAttachment | null> {
  if (!config) return null
  try {
    return { name, data: await renderChart(config, options) }
  } catch (error) {
    logger.error({ err: error, chart: name }, 'rendu de graphique impossible')
    return null
  }
}
