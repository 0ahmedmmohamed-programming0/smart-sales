import { AlertTriangle, CheckCircle2, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  type FieldMappingRule,
  type MappingFieldValueType,
  type SmartSalesTargetField,
} from '../../types/integrations';
import {
  SMART_SALES_TARGET_FIELDS,
  inferSourceFieldType,
  validateFieldMappings,
} from '../../services/integrations/dataMappingEngine';

interface FieldMappingStudioProps {
  providerName: string;
  mappings: FieldMappingRule[];
  canEdit: boolean;
  onSaveMappings: (nextMappings: FieldMappingRule[]) => void;
}

const SOURCE_TYPES: Array<{ value: MappingFieldValueType; label: string }> = [
  { value: 'string', label: 'Text' },
  { value: 'email', label: 'Email' },
  { value: 'phone', label: 'Phone' },
  { value: 'enum_status', label: 'Status / Stage' },
  { value: 'enum_source', label: 'Source / Channel' },
  { value: 'enum_priority', label: 'Priority' },
  { value: 'currency_number', label: 'Currency / Number' },
  { value: 'datetime', label: 'Date / Timestamp' },
  { value: 'identifier', label: 'Record ID' },
];

export function FieldMappingStudio({
  providerName,
  mappings,
  canEdit,
  onSaveMappings,
}: FieldMappingStudioProps) {
  const [draftMappings, setDraftMappings] = useState<FieldMappingRule[]>(mappings);
  const [newSourceName, setNewSourceName] = useState('');
  const [dirty, setDirty] = useState(false);

  const validation = useMemo(
    () => validateFieldMappings(draftMappings),
    [draftMappings]
  );

  const handleUpdateRow = (
    id: string,
    patch: Partial<FieldMappingRule>
  ) => {
    setDraftMappings((prev) =>
      prev.map((rule) => {
        if (rule.id !== id) return rule;
        const next = { ...rule, ...patch };
        next.required =
          next.targetField === 'fullName' || next.targetField === 'email';
        return next;
      })
    );
    setDirty(true);
  };

  const handleAddCustomColumn = () => {
    const clean = newSourceName.trim();
    if (!clean) return;
    if (
      draftMappings.some(
        (m) => m.sourceField.trim().toLowerCase() === clean.toLowerCase()
      )
    ) {
      return;
    }
    setDraftMappings((prev) => [
      ...prev,
      {
        id: `custom_${Date.now()}`,
        sourceField: clean,
        sourceType: inferSourceFieldType(clean),
        targetField: 'ignore',
        required: false,
      },
    ]);
    setNewSourceName('');
    setDirty(true);
  };

  const handleDeleteRow = (id: string) => {
    setDraftMappings((prev) => prev.filter((r) => r.id !== id));
    setDirty(true);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-sm font-semibold text-slate-900">
            Field Mapping — {providerName}
          </h3>
          <p className="text-xs text-slate-500">
            Map external columns to Smart Sales CRM fields. Protected system fields (id, companyId, createdBy, timestamps) cannot be overwritten.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!canEdit}
            onClick={() => {
              setDraftMappings(mappings);
              setDirty(false);
            }}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            Reset
          </button>
          <button
            type="button"
            disabled={!canEdit || !validation.valid || !dirty}
            onClick={() => {
              onSaveMappings(draftMappings);
              setDirty(false);
            }}
            className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            Save Field Mappings
          </button>
        </div>
      </div>

      {/* Validation Status */}
      {validation.issues.length > 0 ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3 space-y-1">
          <div className="flex items-center gap-2 text-xs font-semibold text-amber-900">
            <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
            Mapping Validation ({validation.issues.length} issue
            {validation.issues.length === 1 ? '' : 's'})
          </div>
          <ul className="list-disc pl-5 text-xs text-amber-800 space-y-0.5">
            {validation.issues.map((issue, i) => (
              <li key={`${issue.code}-${i}`}>{issue.message}</li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-2 text-xs text-emerald-800">
          <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
          All required Smart Sales fields (fullName, email) and types are valid.
        </div>
      )}

      {/* Mapping Grid */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
            <tr>
              <th className="px-4 py-2.5 font-semibold">External Field / Column</th>
              <th className="px-4 py-2.5 font-semibold">Source Type</th>
              <th className="px-4 py-2.5 font-semibold">Smart Sales Target Field</th>
              <th className="px-4 py-2.5 font-semibold text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {draftMappings.map((rule) => (
              <tr key={rule.id} className="hover:bg-slate-50/60">
                <td className="px-4 py-2.5">
                  <input
                    type="text"
                    disabled={!canEdit}
                    value={rule.sourceField}
                    onChange={(e) =>
                      handleUpdateRow(rule.id, { sourceField: e.target.value })
                    }
                    className="w-full min-w-[150px] rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-900 disabled:bg-slate-50"
                  />
                </td>
                <td className="px-4 py-2.5">
                  <select
                    disabled={!canEdit}
                    value={rule.sourceType}
                    onChange={(e) =>
                      handleUpdateRow(rule.id, {
                        sourceType: e.target.value as MappingFieldValueType,
                      })
                    }
                    className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-800 disabled:bg-slate-50"
                  >
                    {SOURCE_TYPES.map((st) => (
                      <option key={st.value} value={st.value}>
                        {st.label}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="px-4 py-2.5">
                  <select
                    disabled={!canEdit}
                    value={rule.targetField}
                    onChange={(e) =>
                      handleUpdateRow(rule.id, {
                        targetField: e.target.value as SmartSalesTargetField,
                      })
                    }
                    className="w-full min-w-[210px] rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-900 disabled:bg-slate-50"
                  >
                    {SMART_SALES_TARGET_FIELDS.map((tf) => (
                      <option key={tf.field} value={tf.field}>
                        {tf.label}
                        {tf.required ? ' *' : ''}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="px-4 py-2.5 text-right">
                  <button
                    type="button"
                    disabled={!canEdit}
                    onClick={() => handleDeleteRow(rule.id)}
                    aria-label={`Remove ${rule.sourceField} mapping`}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {canEdit && (
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={newSourceName}
            onChange={(e) => setNewSourceName(e.target.value)}
            placeholder="Add external column name (e.g. Deal Value)"
            className="h-9 flex-1 min-w-[200px] rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={handleAddCustomColumn}
            disabled={!newSourceName.trim()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Field Row
          </button>
        </div>
      )}
    </div>
  );
}
