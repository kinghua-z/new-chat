/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        brand: {
          50: "#EEF0FE",
          100: "#E0E3FD",
          500: "#4F46E5",
          600: "#4338CA",
        },
        ink: {
          50: "#F4F4F6",
          100: "#ECECEF",
          200: "#D9DDE8",
          300: "#C9CCD4",
          400: "#9AA0AB",
          500: "#6B6F7B",
          600: "#4A4E59",
          700: "#33363F",
          800: "#24262E",
          900: "#16161A",
        },
        canvas: "#FAFAFA",
        agent: {
          50: "#EFE9FF",
          500: "#8F6BFF",
          600: "#7A54FF",
        },
        human: {
          50: "#E0F4F6",
          500: "#00A8BC",
          600: "#008FA1",
        },
        service: {
          50: "#E6F0FF",
          500: "#2E7DF4",
          600: "#1F63D6",
        },
        pop: {
          pink: "#E84A8A",
          green: "#22B864",
          red: "#E5484D",
          orange: "#ED9B16",
        },
      },
      borderRadius: {
        bubble: "16px",
      },
      boxShadow: {
        card: "0 1px 3px rgba(22,22,26,0.06)",
        float: "0 8px 24px rgba(22,22,26,0.12)",
        focus: "0 0 0 3px rgba(22,22,26,0.08)",
        nav: "0 4px 12px rgba(79,70,229,0.35)",
        mention: "0 0 0 3px rgba(232,74,138,0.12)",
      },
      transitionTimingFunction: {
        spring: "cubic-bezier(0.34, 1.3, 0.64, 1)",
        smooth: "cubic-bezier(0.22, 1, 0.36, 1)",
      },
      transitionDuration: {
        instant: "120ms",
        fast: "180ms",
        normal: "280ms",
        slow: "380ms",
      },
      keyframes: {
        "msg-in": {
          "0%": { opacity: "0", transform: "translateY(10px) scale(0.92)" },
          "100%": { opacity: "1", transform: "translateY(0) scale(1)" },
        },
        "badge-pop": {
          "0%": { transform: "scale(1)" },
          "40%": { transform: "scale(1.25)" },
          "70%": { transform: "scale(0.97)" },
          "88%": { transform: "scale(1.03)" },
          "100%": { transform: "scale(1)" },
        },
        "panel-slide": {
          "0%": { opacity: "0", transform: "translateX(-20px)" },
          "100%": { opacity: "1", transform: "translateX(0)" },
        },
        "slide-in-right": {
          "0%": { opacity: "0", transform: "translateX(40px)" },
          "100%": { opacity: "1", transform: "translateX(0)" },
        },
        "modal-up": {
          "0%": { opacity: "0", transform: "translateY(16px) scale(0.95)" },
          "100%": { opacity: "1", transform: "translateY(0) scale(1)" },
        },
        "fade-in": {
          "0%": { opacity: "0" },
          "100%": { opacity: "1" },
        },
        "grow-up": {
          "0%": { opacity: "0", transform: "translateY(10px) scale(0.95)" },
          "100%": { opacity: "1", transform: "translateY(0) scale(1)" },
        },
        shake: {
          "0%, 100%": { transform: "translateX(0)" },
          "20%": { transform: "translateX(-4px)" },
          "40%": { transform: "translateX(4px)" },
          "60%": { transform: "translateX(-3px)" },
          "80%": { transform: "translateX(3px)" },
        },
        "dot-bounce": {
          "0%, 80%, 100%": { transform: "translateY(0)" },
          "40%": { transform: "translateY(-5px)" },
        },
      },
      animation: {
        "msg-in": "msg-in 280ms cubic-bezier(0.34,1.3,0.64,1) both",
        "badge-pop": "badge-pop 320ms cubic-bezier(0.34,1.3,0.64,1) both",
        "panel-slide": "panel-slide 380ms cubic-bezier(0.22,1,0.36,1) both",
        "slide-in-right": "slide-in-right 380ms cubic-bezier(0.22,1,0.36,1) both",
        "modal-up": "modal-up 380ms cubic-bezier(0.34,1.3,0.64,1) both",
        "fade-in": "fade-in 180ms ease-out both",
        "grow-up": "grow-up 280ms cubic-bezier(0.34,1.3,0.64,1) both",
        shake: "shake 320ms ease-in-out",
        "dot-bounce": "dot-bounce 1.2s ease-in-out infinite",
      },
      fontFamily: {
        sans: [
          "Inter",
          "-apple-system",
          "BlinkMacSystemFont",
          "PingFang SC",
          "Microsoft YaHei",
          "Segoe UI",
          "sans-serif",
        ],
      },
    },
  },
  plugins: [],
};
