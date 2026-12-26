// UI/ServerUI/src/components/ui/NumberInput.tsx
import type { InputHTMLAttributes } from 'react';

interface NumberInputProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'type' | 'value' | 'onChange'
> {
  value: number | undefined;
  onChange: (value: number | undefined) => void;
  min?: number;
  max?: number;
  step?: number;
  allowEmpty?: boolean;
  invalid?: boolean;
}

export function NumberInput({
  value,
  onChange,
  min,
  max,
  step = 1,
  allowEmpty = false,
  invalid = false,
  className = '',
  ...rest
}: NumberInputProps) {
  return (
    <input
      type="number"
      className={`input${invalid ? ' invalid' : ''} ${className}`.trim()}
      value={value === undefined || Number.isNaN(value) ? '' : value}
      min={min}
      max={max}
      step={step}
      onChange={(event) => {
        const raw = event.target.value;
        if (raw === '') {
          onChange(allowEmpty ? undefined : Number.NaN);
          return;
        }
        const parsed = Number(raw);
        onChange(Number.isFinite(parsed) ? parsed : Number.NaN);
      }}
      {...rest}
    />
  );
}
