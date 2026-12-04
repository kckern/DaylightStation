import { SchoolActivityFrame } from '../portal/SchoolActivityFrame.jsx';
import { SchoolButton } from '../portal/SchoolButton.jsx';

/** Reader for lesson notes and worked examples. */
export default function LearningContentReader({ module, onExit }) {
  const notes = module.type === 'lecture_notes';
  const blocks = notes
    ? (module.document?.blocks ?? [])
    : (module.examples ?? []).map(example => ({ ...example, blockId: example.exampleId, type: 'worked_example' }));
  const kind = notes ? 'Lesson notes' : 'Worked examples';
  const title = module.title ?? module.document?.title ?? kind;

  return (
    <SchoolActivityFrame className="school-learning-reader" title={title}
      actions={<SchoolButton variant="primary" onClick={onExit}>Continue lesson</SchoolButton>}>
      <article className="school-learning-reader__body" aria-label={kind}>
        {blocks.map(block => <LearningBlock key={block.blockId} block={block} />)}
        {blocks.length === 0 && <p>No material has been added yet.</p>}
      </article>
    </SchoolActivityFrame>
  );
}

function LearningBlock({ block }) {
  if (block.type === 'heading') {
    const Heading = ['h2', 'h3', 'h4'][block.level - 1] ?? 'h2';
    return <Heading>{block.text}</Heading>;
  }
  if (block.type === 'definition') return (
    <dl className="school-learning-reader__inset"><dt>{block.term}</dt><dd>{block.definition}</dd></dl>
  );
  if (block.type === 'table') return (
    <div className="school-learning-reader__table" role="region" aria-label={block.caption ?? 'Lesson table'} tabIndex={0}>
      <table data-wide={block.columns.length > 4 || undefined}>
        {block.caption && <caption>{block.caption}</caption>}
        <thead><tr>{block.columns.map((value, index) => <th scope="col" key={index}>{value}</th>)}</tr></thead>
        <tbody>{(block.rows ?? []).map((row, index) => <tr key={index}>{row.map((value, cell) => <td key={cell}>{value}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
  if (block.type === 'worked_example') {
    const answer = block.result ?? block.answer;
    return (
      <section className="school-learning-reader__inset">
        <h2>{block.prompt}</h2>
        <ol>{(block.steps ?? []).map((step, index) => <li key={index}>{step}</li>)}</ol>
        {answer && <p><strong>{answer}</strong></p>}
      </section>
    );
  }
  if (block.type === 'formula') return <pre className="school-learning-reader__inset">{block.text}</pre>;
  if (block.type === 'callout') return <aside className="school-learning-reader__inset" data-tone={block.tone}>{block.text}</aside>;
  if (block.type === 'asset') return <p>{block.alt}</p>;
  if (block.type === 'tool_invitation' || block.type === 'scan_action') {
    return <aside className="school-learning-reader__inset">{block.text ?? block.label ?? 'Continue with the linked activity.'}</aside>;
  }
  return <p>{block.text}</p>;
}
