import { useI18n } from '../../i18n/I18nContext'

export default function TreatmentStatusSelect({ value, onChange, allowPrevious = true, disabled = false, label }) {
  const { t } = useI18n()
  return <select aria-label={label || t('common.status')} className="input !py-1.5" value={value}
    disabled={disabled} onChange={e => onChange(e.target.value)}>
    <option value="done">{t('chart.done')}</option>
    <option value="planned">{t('chart.planned')}</option>
    {allowPrevious && <option value="previous">{t('chart.previous')}</option>}
  </select>
}
