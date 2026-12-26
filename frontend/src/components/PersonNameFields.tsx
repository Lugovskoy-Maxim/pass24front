'use client';

import { PersonNameLabels, PersonNameParts } from '@/lib/person-name';
import { FieldErrors } from '@/lib/form-validation';
import { FormField, FormInput } from './FormField';

interface PersonNameFieldsProps {
  value: PersonNameParts;
  labels: PersonNameLabels;
  onChange: (value: PersonNameParts) => void;
  idPrefix?: string;
  compact?: boolean;
  required?: boolean;
  className?: string;
  errors?: FieldErrors;
  onClearError?: (field: 'lastName' | 'firstName' | 'middleName') => void;
}

export function PersonNameFields({
  value,
  labels,
  onChange,
  idPrefix = 'person',
  compact = false,
  required = true,
  className = '',
  errors,
  onClearError,
}: PersonNameFieldsProps) {
  const set = (field: keyof PersonNameParts, next: string) => {
    onChange({ ...value, [field]: next });
    onClearError?.(field);
  };

  return (
    <div className={`space-y-2 ${className}`}>
      {labels.sectionTitle && (
        <p className="text-sm font-medium text-[var(--text)]">
          {labels.sectionTitle}
        </p>
      )}
      <div
        className={
          compact
            ? 'grid grid-cols-2 gap-3'
            : 'person-name-fields__grid form-grid-3'
        }
      >
        <FormField
          id={idPrefix + '-lastName'}
          label={labels.lastName}
          required={required}
          error={errors?.lastName}
        >
          <FormInput
            id={idPrefix + '-lastName'}
            value={value.lastName}
            onChange={(e) => set('lastName', e.target.value)}
            invalid={!!errors?.lastName}
            autoComplete="family-name"
          />
        </FormField>
        <FormField
          id={idPrefix + '-firstName'}
          label={labels.firstName}
          required={required}
          error={errors?.firstName}
        >
          <FormInput
            id={idPrefix + '-firstName'}
            value={value.firstName}
            onChange={(e) => set('firstName', e.target.value)}
            invalid={!!errors?.firstName}
            autoComplete="given-name"
          />
        </FormField>
        {!compact && (
          <FormField id={idPrefix + '-middleName'} label={labels.middleName}>
            <FormInput
              id={idPrefix + '-middleName'}
              value={value.middleName}
              onChange={(e) => set('middleName', e.target.value)}
              autoComplete="additional-name"
            />
          </FormField>
        )}
      </div>
    </div>
  );
}
