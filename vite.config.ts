import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { stickerLibraryPlugin } from './plugins/sticker-library'

export default defineConfig({
  plugins: [vue(), tailwindcss(), stickerLibraryPlugin()],
})
