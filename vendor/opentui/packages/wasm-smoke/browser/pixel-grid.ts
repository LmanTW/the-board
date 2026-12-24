// Keeps ghostty-web's cells on whole device pixels.
//
// ghostty-web sizes a cell in CSS pixels (13x15, say) and scales its canvas by the device pixel ratio. At 1.5x a 15 px
// row is 22.5 device pixels, so every second row boundary falls in the middle of a pixel, the background fill of one row
// blends over the last pixel of the row above, and a scrollbar thumb or a rule shows a faint line at each seam. It also
// reads the pixel ratio once, so browser zoom or moving the window to another screen leaves the grid blurry.
//
// Here the cell is rounded up to the smallest whole number of CSS pixels that is also a whole number of device pixels
// (at 1.5x: 14 wide = 21 px, 16 high = 24 px), and the renderer follows later changes of the ratio.

const EPSILON = 1e-6

/** The smallest integer >= size whose product with `ratio` is a whole number, or ceil(size) when none is close. */
export function snapToDevicePixels(size: number, ratio: number) {
  const floor = Math.ceil(size - EPSILON)
  if (!(ratio > 0)) return floor
  for (let candidate = floor; candidate <= floor + 16; candidate++) {
    const device = candidate * ratio
    if (Math.abs(device - Math.round(device)) < EPSILON) return candidate
  }
  return floor
}

/**
 * The cell for a font whose characters are `advance` CSS pixels wide at `fontSize`: exactly as wide as a whole number
 * of device pixels (the nearest one), and the font size scaled so a character fills it. Rounding the width up to a size
 * that is also whole in device pixels instead leaves a gap of up to 30% between characters at some display scales
 * (1.2x, 1.4x, 1.6x: a 7.8 px character gets a 10 px cell).
 */
export function planCell(advance: number, ratio: number, fontSize: number) {
  const scale = ratio > 0 ? ratio : 1
  const device = Math.max(1, Math.round(advance * scale))
  const width = device / scale
  return { width, device, fontSize: advance > 0 ? (fontSize * width) / advance : fontSize }
}

/**
 * Makes `canvas.width` read back the value it was last given. A canvas keeps only whole pixels, and ghostty-web compares
 * the size it wants with what the canvas reports on every frame; a cell that is a fraction of a CSS pixel never matches
 * exactly, which would resize and redraw the whole terminal each frame. The canvas itself gets the rounded size.
 */
export function keepCanvasSizeExact(canvas: object, prototype: object = Object.getPrototypeOf(canvas)) {
  for (const name of ["width", "height"] as const) {
    const native = Object.getOwnPropertyDescriptor(prototype, name)
    if (!native?.get || !native.set) continue
    let wanted: number | undefined
    Object.defineProperty(canvas, name, {
      configurable: true,
      get() {
        const actual = native.get!.call(this) as number
        return wanted !== undefined && Math.round(wanted) === actual ? wanted : actual
      },
      set(value: number) {
        wanted = value
        native.set!.call(this, Math.round(value))
      },
    })
  }
}

export interface Metrics {
  width: number
  height: number
  baseline: number
}

/** The measured metrics, with the cell snapped to whole device pixels and the text kept centred in the taller cell. */
export function snapMetrics(measured: Metrics, ratio: number): Metrics {
  const width = snapToDevicePixels(measured.width, ratio)
  const height = snapToDevicePixels(measured.height, ratio)
  return { width, height, baseline: measured.baseline + Math.floor((height - measured.height) / 2) }
}

interface RendererLike {
  metrics: Metrics
  devicePixelRatio: number
  fontSize?: number
  measureFont(): Metrics
}

export interface PixelGrid {
  /** Reads the current ratio and re-measures. Returns true when the cell size changed. */
  refresh(): boolean
  dispose(): void
}

/**
 * Makes the renderer measure whole-device-pixel cells and keep doing so when the pixel ratio changes. `onChange` runs
 * after the cell size changed, so the page can refit the terminal. The renderer notices its own canvas no longer
 * matches and redraws everything on its next frame.
 */
export function alignRenderer(
  renderer: RendererLike,
  options: {
    onChange?: () => void
    ratio?: () => number
    watch?: (listener: () => void) => () => void
    /** Runs `fn` every `ms` milliseconds and returns a stop function. Defaults to setInterval. */
    every?: (fn: () => void, ms: number) => () => void
    /**
     * Makes the cell exactly as wide as a character instead of rounding it up: `advance(size)` is the width of one
     * character at `size` CSS pixels, and the renderer's font size is scaled to fill the cell (see planCell).
     */
    exactWidth?: { fontSize: number; advance: (fontSize: number) => number }
  } = {},
): PixelGrid {
  const currentRatio = options.ratio ?? (() => window.devicePixelRatio || 1)
  const original = renderer.measureFont
  const exact = options.exactWidth
  renderer.measureFont = function (this: RendererLike) {
    if (!exact) return snapMetrics(original.call(this), this.devicePixelRatio)
    const plan = planCell(exact.advance(exact.fontSize), this.devicePixelRatio, exact.fontSize)
    this.fontSize = plan.fontSize
    const measured = original.call(this)
    const height = snapToDevicePixels(measured.height, this.devicePixelRatio)
    return { width: plan.width, height, baseline: measured.baseline + Math.floor((height - measured.height) / 2) }
  }
  const refresh = () => {
    const before = renderer.metrics
    renderer.devicePixelRatio = currentRatio()
    renderer.metrics = renderer.measureFont()
    return before.width !== renderer.metrics.width || before.height !== renderer.metrics.height
  }
  refresh()

  // Two signals, because neither is complete. A media query for the exact current ratio stops matching when the ratio
  // changes (browser zoom, a move to another screen) and has to be re-armed for the new one. Zoom also resizes the
  // window in CSS pixels, so a "resize" event covers browsers and emulators that do not deliver the media event.
  const watch =
    options.watch ??
    ((listener: () => void) => {
      let query: MediaQueryList | undefined
      const arm = () => {
        query?.removeEventListener("change", fire)
        query = window.matchMedia(`(resolution: ${currentRatio()}dppx)`)
        query.addEventListener("change", fire)
      }
      const fire = () => {
        arm()
        listener()
      }
      // Cheap: act only when the ratio really differs from the one the renderer is using.
      const onResize = () => {
        if (currentRatio() !== renderer.devicePixelRatio) fire()
      }
      arm()
      window.addEventListener("resize", onResize)
      return () => {
        query?.removeEventListener("change", fire)
        window.removeEventListener("resize", onResize)
      }
    })
  const apply = () => {
    if (refresh()) options.onChange?.()
  }
  const stop = watch(apply)
  // The events above are not delivered everywhere (an emulated or remote display changes the ratio without a resize or
  // a media-query event), so the ratio is also compared twice a second. The comparison costs nothing when it matches.
  const every = options.every ?? ((fn, ms) => {
    const id = setInterval(fn, ms)
    return () => clearInterval(id)
  })
  const stopPolling = every(() => {
    if (currentRatio() !== renderer.devicePixelRatio) apply()
  }, 500)
  return {
    refresh,
    dispose() {
      stop()
      stopPolling()
      renderer.measureFont = original
    },
  }
}
