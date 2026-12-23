// Giao diện 2.0: bảng màu, cỡ chữ, khoảng cách lấy NGUYÊN từ bản mẫu mới (16 màn hình SC00–SC17, cả 16
// file dùng chung một cấu hình). Đổi màu, cỡ chữ thì sửa ở đây, không rải mã màu lẻ trong component.
//
// Vì sao build Tailwind lúc build thay vì dùng <script src="cdn.tailwindcss.com"> như bản mẫu: server đặt
// CSP script-src 'self', style-src 'self' (chỉ chạy script, style của chính trang). Script CDN bị chặn nên
// giao diện sẽ trắng trơn; và tải code từ máy chủ lạ vào trang bảo mật cũng không nên.
import forms from '@tailwindcss/forms';
import containerQueries from '@tailwindcss/container-queries';

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],

  // Chỉ nền sáng như bản mẫu (user chọn bỏ chế độ tối).
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        primary: '#16324F',
        'on-primary': '#FFFFFF',
        'primary-hover': '#0F243A',
        surface: '#FFFFFF',
        'on-surface': '#0F172A',
        'surface-canvas': '#F5F7FA',
        'surface-subtle': '#F1F5F9',
        'on-surface-secondary': '#475569',
        'on-surface-muted': '#94A3B8',
        outline: '#E5E9F0',
        'outline-strong': '#CBD5E1',
        emerald: '#1FAF67',
        'emerald-dark': '#12804A',
        'emerald-surface': '#ECFDF3',
        'emerald-border': '#A7F3D0',
        crimson: '#E11D48',
        'crimson-dark': '#BE123C',
        'crimson-surface': '#FFF1F2',
        'crimson-border': '#FECDD3',
        amber: '#D97706',
        'amber-dark': '#B45309',
        'amber-surface': '#FFFBEB',
        'amber-border': '#FDE68A',
        sky: '#2563EB',
        'sky-surface': '#EFF6FF',
        'sky-border': '#BFDBFE',
        indigo: '#4F46E5',
        'indigo-surface': '#EEF2FF',
        violet: '#7C3AED',
        'violet-surface': '#F5F3FF',
        'slate-badge-text': '#334155',
      },
      borderRadius: {
        sm: '8px',
        DEFAULT: '10px',
        md: '12px',
        lg: '16px',
        full: '9999px',
      },
      spacing: {
        xs: '4px',
        sm: '8px',
        md: '12px',
        lg: '16px',
        xl: '24px',
        '2xl': '32px',
        topbar: '60px',
        sidebar: '256px',
      },
      fontFamily: {
        headline: ['"Be Vietnam Pro"', 'sans-serif'],
        kpi: ['"Be Vietnam Pro"', 'sans-serif'],
        title: ['"Be Vietnam Pro"', 'sans-serif'],
        body: ['"Be Vietnam Pro"', 'sans-serif'],
        label: ['"Be Vietnam Pro"', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'monospace'],
      },
      fontSize: {
        'headline-lg': ['26px', { lineHeight: '34px', letterSpacing: '-0.02em', fontWeight: '700' }],
        'headline-md': ['18px', { lineHeight: '26px', letterSpacing: '-0.01em', fontWeight: '600' }],
        'kpi-lg': ['30px', { lineHeight: '36px', letterSpacing: '-0.02em', fontWeight: '700' }],
        'title-sm': ['14px', { lineHeight: '20px', fontWeight: '600' }],
        'body-md': ['14px', { lineHeight: '22px', fontWeight: '400' }],
        'body-sm': ['13px', { lineHeight: '18px', fontWeight: '500' }],
        'label-lg': ['14px', { lineHeight: '20px', fontWeight: '600' }],
        'label-md': ['12px', { lineHeight: '16px', fontWeight: '500' }],
        'label-sm': ['12px', { lineHeight: '14px', fontWeight: '600' }],
        'mono-sm': ['12.5px', { lineHeight: '18px', fontWeight: '400' }],
      },
      transitionDuration: {
        'state-change': '120ms',
        'surface-enter': '200ms',
        'surface-exit': '150ms',
      },
      transitionDelay: {
        'state-change': '0ms',
        'surface-enter': '0ms',
        'surface-exit': '0ms',
      },
      transitionTimingFunction: {
        'state-change': 'ease-out',
        'surface-enter': 'cubic-bezier(0.2, 0, 0, 1)',
        'surface-exit': 'cubic-bezier(0.3, 0, 1, 1)',
      },
    },
  },
  plugins: [forms, containerQueries],
};
