import type { Config } from 'tailwindcss';

// Colour utilities resolve to the semantic CSS variables defined in app.css
// (tech-gui.md §5.1). The default palette is replaced, not extended, so a stray
// `bg-red-500` or literal hex simply has no class — token discipline is
// structural, not a lint afterthought. Values live once in app.css; a theme
// switch swaps them.

/** A token as a colour Tailwind can fade: an opacity step (bg-accent/15) mixes the
 *  variable with transparent. A bare `var(--x)` can't be faded, and Tailwind would
 *  silently drop every class that tries. */
const token = (name: string): string => `color-mix(in srgb, var(--${name}) calc(<alpha-value> * 100%), transparent)`;

export default {
  content: ['./src/**/*.{html,svelte,ts}'],
  theme: {
    colors: {
      transparent: 'transparent',
      current: 'currentColor',
      inherit: 'inherit',
      bg: token('bg'),
      surface: token('surface'),
      'surface-raised': token('surface-raised'),
      'surface-inset': token('surface-inset'),
      'surface-panel': token('surface-panel'),
      'surface-well': token('surface-well'),
      fg: token('text'),
      muted: token('text-muted'),
      faint: token('text-faint'),
      accent: token('accent'),
      'accent-fg': token('accent-fg'),
      focus: token('focus-ring'),
      glass: token('glass'),
      overlay: token('overlay'),
      'status-ok': token('status-ok'),
      'status-warn': token('status-warn'),
      'status-crit': token('status-crit'),
      'status-off': token('status-off')
    },
    extend: {
      fontFamily: {
        sans: ['Helvetica Neue', 'Helvetica', 'Arial', 'sans-serif'],
        // Same tail as the terminal's stack (screens/TerminalView.svelte), and for the
        // same reason: the chrome's `font-mono` also renders raw remote output — snippet
        // results and SFTP file previews, and any remote path or filename it lists. The
        // patched families stay behind the generic `monospace` so they can never become
        // the chrome's typeface.
        mono: [
          'ui-monospace',
          'SFMono-Regular',
          'Menlo',
          'Monaco',
          'Consolas',
          'monospace',
          'Symbols Nerd Font Mono',
          'Symbols Nerd Font',
          'MesloLGS NF',
          'JetBrainsMono Nerd Font Mono',
          'JetBrainsMono Nerd Font',
          'Hack Nerd Font Mono',
          'Hack Nerd Font',
          'FiraCode Nerd Font Mono',
          'FiraCode Nerd Font'
        ]
      },
      // Border tokens live under borderColor only, so `border-default`/
      // `border-strong` work without polluting text-/bg-/ring- with a hairline
      // grey. Bare `border` (and preflight's universal border-color) uses DEFAULT.
      borderColor: {
        DEFAULT: 'var(--border)',
        default: 'var(--border)',
        strong: 'var(--border-strong)'
      },
      // The one soft elevation for floating elements (brandbook §05); value is a
      // per-theme token so it stays visible on dark.
      boxShadow: { soft: 'var(--shadow-soft)' }
    }
  },
  plugins: []
} satisfies Config;
