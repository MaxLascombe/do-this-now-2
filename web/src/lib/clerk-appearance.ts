// Theme for Clerk's prebuilt <SignIn /> card, matched to the app's dark
// zinc + emerald palette.
//
// Uses Clerk Core 3 variable names (@clerk/ui, which @clerk/tanstack-react-start
// v1 loads at runtime). Core 3 silently ignores the older names — colorText,
// colorTextSecondary, colorInputBackground, colorInputText — and the
// `appearance` prop is typed `any` here, so a stale name compiles fine and
// just falls back to Clerk's light-theme default. That is how the card ended
// up with near-black text on a near-black background. The guard test in
// __tests__/clerk-appearance.test.ts keeps the old names out.
//
// colorNeutral matters as much as the text colors: Clerk derives borders,
// dividers, muted surfaces and hover states from it, and its default (black)
// makes all of them invisible on a dark card.
export const clerkAppearance = {
  variables: {
    colorPrimary: '#34d399', // emerald-400, the app's accent
    colorPrimaryForeground: '#022c22', // emerald-950: dark text on the accent
    colorBackground: '#18181b', // zinc-900: clearly lifted off the #0a0a0a page
    colorForeground: '#fafafa', // zinc-50
    colorMutedForeground: '#a1a1aa', // zinc-400
    colorNeutral: '#ffffff',
    colorInput: '#27272a', // zinc-800
    colorInputForeground: '#fafafa',
    colorDanger: '#fb7185', // rose-400
    colorSuccess: '#34d399',
    colorWarning: '#fbbf24',
    colorRing: '#34d399',
    colorShadow: '#000000',
    colorModalBackdrop: '#000000',
    fontFamily: "'JetBrains Mono', ui-monospace, monospace",
    borderRadius: '0.75rem',
  },
  // Style objects rather than Tailwind classes: Tailwind v4 utilities live in
  // a cascade layer, so Clerk's unlayered CSS-in-JS wins over them.
  elements: {
    rootBox: { marginInline: 'auto' },
    cardBox: {
      border: '1px solid #27272a', // zinc-800
      boxShadow: '0 25px 50px -12px rgb(0 0 0 / 0.6)',
    },
    // Clerk defaults these to a translucent label and an ~11% border, which
    // reads as an empty box on a dark card.
    socialButtonsBlockButton: { borderColor: '#3f3f46' }, // zinc-700
    socialButtonsBlockButtonText: { color: '#fafafa' },
    dividerLine: { backgroundColor: '#3f3f46' },
  },
} as const
