import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: "class",
  content: [
    "./src/app/**/*.{ts,tsx}",
    "./src/components/**/*.{ts,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        brand: {
          50: "#fffaeb",
          100: "#fdf0c8",
          200: "#fbe08d",
          300: "#f9cb51",
          400: "#f7b429",
          500: "#faa419",
          600: "#d4770a",
          700: "#b0570c",
          800: "#8f4410",
          900: "#763a11",
          950: "#431d06",
        },
        gold: {
          50: "#fffaeb",
          100: "#fdf0c8",
          200: "#fbe08d",
          300: "#f9cb51",
          400: "#f7b429",
          500: "#faa419",
          600: "#d4770a",
          700: "#b0570c",
          800: "#8f4410",
          900: "#763a11",
          950: "#431d06",
        },
        navy: {
          50: "#eff6ff",
          100: "#dbeafe",
          200: "#bfdbfe",
          300: "#93c5fd",
          400: "#60a5fa",
          500: "#3b82f6",
          600: "#2563eb",
          700: "#1d4ed8",
          800: "#1e40af",
          900: "#1e3a8a",
          950: "#172554",
        },
      },
      fontFamily: {
        sans: ["var(--font-inter)", "system-ui", "sans-serif"],
      },
      boxShadow: {
        card: "0 1px 2px 0 rgb(15 23 42 / 0.04), 0 1px 3px 0 rgb(15 23 42 / 0.06)",
        "card-hover": "0 12px 28px -12px rgb(15 23 42 / 0.18)",
      },
    },
  },
  plugins: [],
};
export default config;
