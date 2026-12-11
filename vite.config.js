import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      // Medidor de lecturas: todo `from 'firebase/firestore'` pasa por
      // src/firebase/firestoreMedido.js (reexporta el SDK y cuenta lecturas).
      // Para quitarlo, borrar esta entrada.
      { find: /^firebase\/firestore$/, replacement: fileURLToPath(new URL('./src/firebase/firestoreMedido.js', import.meta.url)) },
    ],
  },
})
