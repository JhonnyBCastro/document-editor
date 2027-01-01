import { Extension, type JSONContent } from '@tiptap/core';
import type { Node as ProseMirrorNode, Schema } from '@tiptap/pm/model';

const cellMetadata = ['backgroundColor', 'editable', 'fieldId', 'fieldType', 'isHeader'];
const alignment = ['left', 'center', 'right', 'justify'];

// Preserve known attributes from archived exemplars without assigning their product-specific behavior.
export const ExemplarAttributes = Extension.create({
  name: 'liveDemoExemplarAttributes',
  addGlobalAttributes() {
    return [
      {
        types: ['tableCell', 'tableHeader'],
        attributes: Object.fromEntries(cellMetadata.map(name => [name, { default: null, rendered: false }])),
      },
      { types: ['table'], attributes: { editable: { default: null, rendered: false } } },
      {
        types: ['paragraph', 'heading'],
        attributes: {
          textAlign: {
            default: null,
            renderHTML: attrs => alignment.includes(attrs.textAlign)
              ? { style: `text-align: ${attrs.textAlign}` }
              : {},
          },
        },
      },
    ];
  },
});

function assertAttributes(attrs: unknown, allowed: object | undefined, type: string) {
  if (attrs === undefined) return;
  if (!attrs || typeof attrs !== 'object' || Array.isArray(attrs)) {
    throw new Error(`Atributos inválidos em “${type}”.`);
  }
  for (const name of Object.keys(attrs)) {
    if (!allowed || !Object.prototype.hasOwnProperty.call(allowed, name)) {
      throw new Error(`A Demo não reconhece o atributo “${name}” em “${type}”.`);
    }
  }
}

function assertSupported(value: unknown, schema: Schema): asserts value is JSONContent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('O JSON contém um nó inválido.');
  }
  const { type, attrs, content, marks, text } = value as Record<string, unknown>;
  if (typeof type !== 'string' || !Object.prototype.hasOwnProperty.call(schema.nodes, type)) {
    throw new Error(`A Demo não reconhece o nó “${String(type)}”.`);
  }
  assertAttributes(attrs, schema.nodes[type].spec.attrs, type);
  if (type === 'text' && typeof text !== 'string') throw new Error('Nó de texto inválido.');
  if (marks !== undefined && !Array.isArray(marks)) throw new Error('Lista de marcas inválida.');
  for (const mark of (marks as unknown[] | undefined) ?? []) {
    const tag = mark as { type?: unknown; attrs?: unknown } | null;
    if (typeof tag?.type !== 'string' || !Object.prototype.hasOwnProperty.call(schema.marks, tag.type)) {
      throw new Error(`A Demo não reconhece a marca “${String(tag?.type)}”.`);
    }
    assertAttributes(tag.attrs, schema.marks[tag.type].spec.attrs, tag.type);
  }
  if (content !== undefined && !Array.isArray(content)) throw new Error(`Conteúdo inválido em “${type}”.`);
  for (const child of (content as unknown[] | undefined) ?? []) assertSupported(child, schema);
}

export function readDocument(source: string, schema: Schema): ProseMirrorNode {
  const json: unknown = JSON.parse(source);
  assertSupported(json, schema);
  if (json.type !== schema.topNodeType.name) throw new Error('O JSON deve ter “doc” como nó raiz.');
  const document = schema.nodeFromJSON(json);
  document.check();
  return document;
}
