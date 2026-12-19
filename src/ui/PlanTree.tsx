import { count, ms } from '../core/format'
import type { PlanNode } from '../core/types'

export function nodeKind(node: PlanNode): 'scan' | 'index' | 'other' {
  if (node.indexName) return 'index'
  return node.type === 'Seq Scan' ? 'scan' : 'other'
}

function Node({ node }: { node: PlanNode }) {
  return (
    <li>
      <div className={`node ${nodeKind(node)}`}>
        <div className="node-head">
          <strong>{node.type}</strong>
          {node.relation && <span>on {node.relation}</span>}
          {node.totalTimeMs !== undefined && <span className="time">{ms(node.totalTimeMs)}</span>}
        </div>
        {node.indexName && <code>using {node.indexName}</code>}
        {node.indexCond && <code>{node.indexCond}</code>}
        {node.filter && <code>filter {node.filter}</code>}
        {node.sortKey && <code>sort by {node.sortKey.join(', ')}</code>}
        <div className="node-meta">
          {count(node.actualRows ?? node.estimatedRows)} rows
          {node.rowsRemoved ? `, ${count(node.rowsRemoved)} read and thrown away` : ''}
        </div>
      </div>
      {node.children.length > 0 && (
        <ul>
          {node.children.map((child, i) => (
            <Node key={i} node={child} />
          ))}
        </ul>
      )}
    </li>
  )
}

export function PlanTree({ plan, title }: { plan: PlanNode; title: string }) {
  return (
    <figure className="plan">
      <figcaption>{title}</figcaption>
      <ul className="tree">
        <Node node={plan} />
      </ul>
    </figure>
  )
}
