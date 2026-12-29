import { createRoot } from 'react-dom/client';
import './styles/colors.css';
import './styles/typography.css';
import './styles/base.css';
import './shared/ui.css';
import { App } from './app/window-entry';
import { ThemeRoot } from './theme/theme-root';
import { ShortcutProvider } from './shared/shortcuts';

document.addEventListener('contextmenu', event => event.preventDefault());

createRoot(document.getElementById('root')!).render(<ThemeRoot><ShortcutProvider><App /></ShortcutProvider></ThemeRoot>);
