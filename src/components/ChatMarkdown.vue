<script setup lang="ts">
/** AI 回答的 Markdown (渲染逻辑与安全约束见 ChatMarkdownBody.ts); 字号跟随外层容器 */
import ChatMarkdownBody from './ChatMarkdownBody.ts'

defineProps<{ text: string; streaming?: boolean }>()
</script>

<template>
  <ChatMarkdownBody :text="text" :streaming="streaming" />
</template>

<style>
/* 不加 scoped: 元素由渲染函数生成。全部挂在 .chat-md 下, 配色只用令牌 */
.chat-md {
  min-width: 0;
  overflow-wrap: anywhere;
  word-break: normal;
  -webkit-user-select: text;
  user-select: text;
}
.chat-md > :first-child { margin-top: 0; }
.chat-md > :last-child { margin-bottom: 0; }
.chat-md p,
.chat-md ul,
.chat-md ol,
.chat-md blockquote,
.chat-md .chat-md-code,
.chat-md .chat-md-table {
  margin: 0 0 0.75em;
}
.chat-md h1,
.chat-md h2,
.chat-md h3,
.chat-md h4,
.chat-md h5,
.chat-md h6 {
  margin: 1.1em 0 0.45em;
  font-weight: var(--fw-semibold, 600);
  line-height: 1.4;
  color: var(--text);
}
.chat-md h1 { font-size: 1.3em; }
.chat-md h2 { font-size: 1.18em; }
.chat-md h3 { font-size: 1.08em; }
.chat-md h4,
.chat-md h5,
.chat-md h6 { font-size: 1em; }
.chat-md strong { font-weight: var(--fw-semibold, 600); color: var(--text); }
.chat-md ul { padding-left: 1.4em; }
/* 两位数序号也放得下 */
.chat-md ol { padding-left: 2em; }
.chat-md li { margin: 0.2em 0; }
.chat-md li > ul,
.chat-md li > ol { margin: 0.2em 0 0; }
.chat-md li::marker { color: var(--text-3); }
.chat-md li.chat-md-task { list-style: none; display: flex; gap: 0.5em; align-items: baseline; margin-left: -1.4em; }
.chat-md li.chat-md-task input { margin: 0; flex-shrink: 0; accent-color: var(--brand); }
.chat-md blockquote {
  padding: 0.1em 0 0.1em 0.9em;
  border-left: 3px solid var(--border-strong);
  color: var(--text-2);
}
.chat-md a {
  color: var(--brand);
  text-decoration: underline;
  text-underline-offset: 0.18em;
  text-decoration-thickness: 1px;
}
.chat-md hr { border: 0; border-top: 1px solid var(--border); margin: 1em 0; }
.chat-md code {
  font-family: var(--font-mono);
  font-size: 0.9em;
  padding: 0.1em 0.35em;
  border-radius: var(--radius-xs, 4px);
  background: var(--surface-2);
  color: var(--text);
}
.chat-md .chat-md-code {
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface-2);
  overflow: hidden;
  max-width: 100%;
}
.chat-md .chat-md-code-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: 0 var(--space-1) 0 var(--space-3);
  min-height: 36px;
  border-bottom: 1px solid var(--border);
  color: var(--text-3);
  font-size: 0.86em;
}
.chat-md .chat-md-copy {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  min-height: 32px;
  padding: 0 var(--space-2);
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--text-2);
  font: inherit;
  cursor: pointer;
}
.chat-md .chat-md-copy:hover { background: var(--surface-3); color: var(--text); }
.chat-md pre {
  margin: 0;
  padding: var(--space-3);
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  line-height: 1.55;
}
.chat-md pre code {
  padding: 0;
  background: none;
  border-radius: 0;
  font-size: 0.88em;
  white-space: pre;
  overflow-wrap: normal;
  word-break: normal;
}
.chat-md .chat-md-table {
  max-width: 100%;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  border: 1px solid var(--border);
  border-radius: var(--radius);
}
.chat-md table { border-collapse: collapse; min-width: 100%; font-size: 0.94em; }
.chat-md th,
.chat-md td {
  padding: 0.45em 0.75em;
  border-bottom: 1px solid var(--border);
  text-align: left;
  vertical-align: top;
  min-width: 5em;
}
.chat-md th { background: var(--surface-2); font-weight: var(--fw-semibold, 600); color: var(--text); white-space: nowrap; }
.chat-md tbody tr:last-child td { border-bottom: 0; }
.chat-md .chat-md-raw { white-space: pre-wrap; }
.chat-md :focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
</style>
