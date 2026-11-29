// El informe de un agente o el aviso de una tarea terminada no empiezan un turno (turns.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { reportKind, isAgentReport, finishedTasks } = require('../src/main/turns');

test('se reconocen los informes de agentes y los avisos de tareas, y nada más', () => {
  assert.equal(reportKind({ request: '<agent-message from="a1">Hecho: 3 archivos</agent-message>' }), 'agent-message');
  assert.equal(reportKind({ prompt: '  \n<task-notification>\n<task-id>x</task-id>' }), 'task-notification');
  assert.equal(reportKind({ request: '<TASK-NOTIFICATION id="1">' }), 'task-notification');
  assert.equal(isAgentReport({ request: 'Arregla el formulario: <agent-message> no es un informe aquí' }), false);
  assert.equal(isAgentReport({ request: '<agent-messages>' }), false); // otra etiqueta
  assert.equal(isAgentReport({ prompt: 'hola' }), false);
  assert.equal(isAgentReport(null), false);
  // El texto largo (request) manda sobre el recortado (prompt).
  assert.equal(isAgentReport({ request: 'hola', prompt: '<agent-message>' }), false);
});

test('se sabe qué tareas en segundo plano han terminado', () => {
  // Tal como lo manda Claude Code 2.1.332 con una segunda opinión larga.
  const one = (id) => `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n<summary>MCP task ${id} (claudhome-codex/segunda_opinion) completed.</summary>\n<result>\nSegunda opinión…\n</result>\n</task-notification>`;
  assert.deepEqual(finishedTasks({ request: one('kz35821nq'), prompt: one('kz35821nq').slice(0, 80) }), ['kz35821nq']);
  assert.deepEqual(finishedTasks({ request: `${one('k1')}\n${one('k2')}` }), ['k1', 'k2']);
  assert.deepEqual(finishedTasks({ request: `Mira esto: ${one('k1')}` }), []); // lo ha escrito el usuario
  assert.deepEqual(finishedTasks({ request: '<agent-message from="a1">Hecho</agent-message>' }), []);
  assert.deepEqual(finishedTasks(null), []);
});
