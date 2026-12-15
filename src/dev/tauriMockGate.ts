// Должен быть ПЕРВЫМ импортом main.ts: модули приложения (useProgress, useAuth,
// useSettings…) зовут invoke/listen уже при импорте, поэтому мок Tauri ставится
// синхронно до их вычисления. В prod-сборке условие — константа false, ветка и
// весь src/dev/* вырезаются (мок не попадает в бандл).
import { installMockTauri } from "./mockTauri";

if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) {
  installMockTauri();
}
