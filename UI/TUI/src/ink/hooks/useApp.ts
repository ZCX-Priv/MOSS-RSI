// UI/TUI/src/ink/hooks/useApp.ts
import { useContext } from 'react';

import { AppContext, type Props } from '../components/app-context';

/**
 * 访问此 Ink 应用的输出流和手动退出处理器。
 */
const useApp = (): Props => useContext(AppContext);
export { useApp };
