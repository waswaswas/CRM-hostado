type Props = { sources?: string[]; value: string; onChange: (value: string) => void }

export function SourceFilter({ sources = [], value, onChange }: Props) {
  // Keep the selected option available when the last matching contact moves or a request fails.
  const options = value && !sources.includes(value) ? [value, ...sources] : sources
  return <select aria-label="Filter by source" value={value} onChange={event => onChange(event.target.value)}>
    <option value="">All sources</option>
    {options.map(source => <option key={source} value={source}>{source}</option>)}
  </select>
}
