/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"DM Sans"', 'Inter', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'monospace'],
      },
      colors: {
        surface: {
          ground: '#F7F7F2',
          card: '#FFFFFF',
          subtle: '#FAFBF8',
          border: '#EAECE6',
        },
        sage: {
          DEFAULT: '#527C65',
          dark: '#416350',
          light: '#EAF3EB',
          subtle: '#F2F8F3',
          border: '#CDE3D2',
        },
        amber: {
          DEFAULT: '#DDA65A',
          dark: '#C89246',
          light: '#FAF3E8',
          border: '#F2DFBE',
        },
        content: {
          primary: '#292E2A',
          secondary: '#858D84',
          muted: '#A5ADA4',
          light: '#C7CEC6',
        },
        traffic: {
          red: '#D96A60',
          'red-light': '#FCEEED',
          yellow: '#E5B34F',
          'yellow-light': '#FDF7EB',
          green: '#5C9B70',
          'green-light': '#EDF6F0',
        },
      },
      boxShadow: {
        'card': '0 1px 3px rgba(41, 46, 42, 0.04), 0 1px 2px rgba(41, 46, 42, 0.02)',
        'card-hover': '0 4px 12px rgba(41, 46, 42, 0.06), 0 1px 3px rgba(41, 46, 42, 0.04)',
        'dropdown': '0 10px 25px -5px rgba(41, 46, 42, 0.08), 0 8px 10px -6px rgba(41, 46, 42, 0.04)',
      },
    },
  },
  plugins: [],
}
