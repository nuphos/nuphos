/** "Yuanlin answered: Which regions? → us-east", one muted line per question. */
export function DecisionRecord({ text }: { text: string }) {
  return (
    <div className="flex flex-col py-1 pl-11 text-[12px] text-tertiary" data-decision-record="">
      {text.split('\n').map((line, index) => (
        <span key={index}>{line}</span>
      ))}
    </div>
  )
}
