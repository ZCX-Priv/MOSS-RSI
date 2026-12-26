// UI/ServerUI/src/components/ui/Select.tsx
import type { SelectHTMLAttributes } from 'react';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'onChange'> {
  options: SelectOption[];
  onChange: (value: string) => void;
  invalid?: boolean;
}

export function Select({
  options,
  onChange,
  invalid = false,
  className = '',
  ...rest
}: SelectProps) {
  return (
    <select
      className={`select${invalid ? ' invalid' : ''} ${className}`.trim()}
      onChange={(event) => onChange(event.target.value)}
      {...rest}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value} disabled={option.disabled}>
          {option.label}
        </option>
      ))}
    </select>
  );
}
