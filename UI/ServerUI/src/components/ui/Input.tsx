// UI/ServerUI/src/components/ui/Input.tsx
import type { InputHTMLAttributes, TextareaHTMLAttributes } from 'react';

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean;
}

export function Input({ invalid = false, className = '', ...rest }: InputProps) {
  return <input className={`input${invalid ? ' invalid' : ''} ${className}`.trim()} {...rest} />;
}

interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean;
}

export function Textarea({ invalid = false, className = '', ...rest }: TextareaProps) {
  return (
    <textarea className={`textarea${invalid ? ' invalid' : ''} ${className}`.trim()} {...rest} />
  );
}
