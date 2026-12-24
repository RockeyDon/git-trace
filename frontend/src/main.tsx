import { createRoot } from 'react-dom/client';
import './styles/colors.css';
import './styles/typography.css';
import './styles/base.css';
import './shared/ui.css';
import { App } from './app/window-entry';

document.addEventListener('contextmenu', event => event.preventDefault());

createRoot(document.getElementById('root')!).render(<App />);
