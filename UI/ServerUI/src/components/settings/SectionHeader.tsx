// UI/ServerUI/src/components/settings/SectionHeader.tsx
import { RotateCcw, Save } from 'lucide-react';

import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';

interface SectionHeaderProps {
  title: string;
  description: string;
  dirty: boolean;
  saving: boolean;
  onSave: () => void;
  onReset: () => void;
}

export function SectionHeader({
  title,
  description,
  dirty,
  saving,
  onSave,
  onReset,
}: SectionHeaderProps) {
  return (
    <div className="settings-section-header">
      <div>
        <h2 className="settings-section-title">{title}</h2>
        <p className="settings-section-desc">{description}</p>
      </div>
      <div className="settings-savebar">
        {dirty && <Badge tone="warning">有未保存修改</Badge>}
        <Button
          variant="secondary"
          size="sm"
          icon={<RotateCcw />}
          disabled={!dirty || saving}
          onClick={onReset}
        >
          还原
        </Button>
        <Button
          variant="primary"
          size="sm"
          icon={<Save />}
          disabled={!dirty}
          loading={saving}
          onClick={onSave}
        >
          保存修改
        </Button>
      </div>
    </div>
  );
}
