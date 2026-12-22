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
    // The app's primary buttons are white pills with dark text (bg-zinc-50
    // text-zinc-900); emerald is the progress/won accent, kept for links and
    // the focus ring below.
    colorPrimary: '#fafafa', // zinc-50
    colorPrimaryForeground: '#18181b', // zinc-900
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
    // Match the app's primary button: flat white pill, zinc-100 on hover.
    formButtonPrimary: {
      borderRadius: '9999px',
      backgroundImage: 'none',
      boxShadow: 'none',
      fontWeight: 600,
      '&:hover, &:focus-visible': { backgroundColor: '#f4f4f5' },
    },
    // Links stay emerald (the app's accent) rather than inheriting the white
    // primary.
    footerActionLink: {
      color: '#34d399',
      '&:hover': { color: '#6ee7b7' },
    },
    formFieldAction: { color: '#34d399' },
    identityPreviewEditButton: { color: '#34d399' },
    formResendCodeLink: { color: '#34d399' },
  },
} as const
