import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ProjectTabs } from './project-tabs';
import '../styles/colors.css';
import '../styles/typography.css';
import '../styles/base.css';
import '../shared/ui.css';
import './window-entry.css';

const initial = Array.from({ length: 12 }, (_, index) => ({
  key: `p${index}`, name: `Project ${index} long project name`, path: `/test/${index}`, branch: 'feature/long-branch-name',
}));

function Preview() {
  const [active, setActive] = useState('p11');
  const [tabs, setTabs] = useState(initial);
  return <ProjectTabs tabs={tabs} active={active} busy={new Set(['p11'])} failed={new Set(['p10'])} onActivate={setActive}
    onClose={key => setTabs(tabs.filter(tab => tab.key !== key))} />;
}

createRoot(document.getElementById('root')!).render(<Preview />);
