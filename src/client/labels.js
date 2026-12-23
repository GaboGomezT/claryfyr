/** Quick labels, each with the instruction the agent receives. */
export const LABELS = [
  { id: 'clarify', name: 'Clarify this', instruction: 'Rewrite this so it cannot be read two ways.' },
  { id: 'verify', name: 'Verify this', instruction: 'Check this against the code or the facts before relying on it.' },
  { id: 'detail', name: 'Missing detail', instruction: 'Add the detail that is missing here.' },
  { id: 'scope', name: 'Out of scope', instruction: 'Remove this from the plan or move it out of scope.' },
  { id: 'alternatives', name: 'Consider alternatives', instruction: 'Weigh at least one alternative and say why you chose.' },
  { id: 'tests', name: 'Needs tests', instruction: 'Add tests that cover this.' },
  { id: 'good', name: 'Looks good', instruction: 'No change needed: keep this as it is.' },
];

/** "line 4", "lines 2–3, 7". */
export function lineLabel(ranges) {
  const list = ranges.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join(', ');
  return `${ranges.length === 1 && ranges[0][0] === ranges[0][1] ? 'line' : 'lines'} ${list}`;
}
