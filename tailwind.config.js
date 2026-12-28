/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./src/**/*.{js,jsx,ts,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        primary: '#4F46E5',
        secondary: '#6B7280',
      },
      fontSize: {
        xxs: '0.7rem',
      },
      lineHeight: {
        tight: '1',
      },
      boxShadow:{
          b:'0 1px 5px 0 rgba(0,0,0,.5)',
      }
    },
  },
  plugins: [],
} 