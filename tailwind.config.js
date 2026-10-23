/** @type {import('tailwindcss').Config} */
const token = (name) => `var(--cms-${name})`;

export default {
  content: ['./client/**/*.{js,jsx}', './admin-index.html'],
  theme: {
    extend: {
      // Admin design tokens (client/ui/tokens.css). Use these, never hex classes, in client/ui/*.
      colors: {
        canvas: token('bg'),
        surface: token('surface'),
        'surface-2': token('surface-2'),
        fg: token('text'),
        muted: token('muted'),
        subtle: token('border'),
        strong: token('border-strong'),
        accent: {
          DEFAULT: token('accent'),
          strong: token('accent-strong'),
          contrast: token('accent-contrast'),
          soft: token('accent-soft'),
          text: token('accent-text'),
        },
        success: { DEFAULT: token('success'), soft: token('success-soft'), text: token('success-text') },
        warning: { DEFAULT: token('warning'), soft: token('warning-soft'), text: token('warning-text') },
        danger: { DEFAULT: token('danger'), soft: token('danger-soft'), text: token('danger-text') },
        info: { DEFAULT: token('info'), soft: token('info-soft'), text: token('info-text') },
        neutral: { soft: token('neutral-soft'), text: token('neutral-text') },
        overlay: token('overlay'),
      },
      borderColor: {
        subtle: token('border'),
        strong: token('border-strong'),
      },
      borderRadius: {
        cms: token('radius'),
        'cms-sm': token('radius-sm'),
      },
      boxShadow: {
        cms: token('shadow'),
        'cms-raised': token('shadow-raised'),
      },
      fontFamily: {
        cms: token('font'),
      },
    },
  },
  plugins: [],
};
