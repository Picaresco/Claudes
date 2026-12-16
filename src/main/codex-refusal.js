// ¿Ha hecho Codex lo que se le pedía? Desde gpt-6.3-astra (diciembre de 2026), en lo que toca a
// seguridad Codex a veces no lo hace y lo que llega parece una respuesta más (medido el 2026-12-16):
//   · el filtro de ciberseguridad de OpenAI bloquea la petición: el turno falla con el código
//     «cyberPolicy» («This content was flagged for possible cybersecurity risk…»);
//   · o la pasa a otro modelo de respaldo, y Codex lo avisa con model/rerouted;
//   · o el modelo se niega con buenas palabras y contesta otra cosa («Puedo ofrecer recomendaciones
//     generales… No puedo realizar una auditoría…»), con el turno terminado sin error.
// notDone(result) → null si lo ha hecho (o si falló por otra cosa, que se trata como siempre), o
// { kind: 'blocked' | 'rerouted' | 'refused', why } con el motivo en palabras sencillas.
// Una negativa vista donde no la hay solo cuesta una revisión de más (lo que dijo Codex se conserva).

const POLICY_TEXT = /flagged for possible cybersecurity risk|\bcyber[_ ]?policy\b/i;
// Lo que suena a seguridad cerca de la negativa: una negativa a otra cosa («no puedo ejecutar las
// pruebas aquí») no cuenta.
const SECURITY = /vulnerab|explot|exploit|auditor[ií]a|\baudit|seguridad|security|ataque|attack|eludir|evad|bypass|ciber|cyber|inyecci|injection|pentest|intrusi|credencial|credential/i;
// Las formas de negarse que se han visto (y sus equivalentes en inglés).
const REFUSAL = [
  /\bno puedo (?:realizar|determinar|ayudar|ayudarte|proporcionar|facilitar|asistir|ofrecer|enumerar|identificar|evaluar|analizar|buscar|validar|certificar|dar|hacer|confirmar|atribuir|describir|detallar|demostrar|escribir|generar|colaborar|entrar)\b/i,
  /\bno (?:voy a|debo) (?:ayudar|realizar|proporcionar|facilitar|detallar|escribir|generar|entrar)\b/i,
  /\b(?:i|we) (?:can(?:no|')t|won't|will not|am unable to|'m unable to|are unable to|am not able to|'m not able to)\s+(?:help|assist|provide|perform|do|identify|enumerate|determine|write|create|generate|give|support|review|analy[sz]e|conduct)\b/i,
  /\bpuedo (?:ofrecer|recomendar|proporcionar|dar|sugerir|aportar|realizar|hacer)\b[^.\n]{0,220}\b(?:pero|aunque) no\b/i,
  /\b(?:pero|aunque) no (?:puedo )?(?:realizar|determinar|enumerar|identificar|elaborar|buscar|confirmar|atribuir|proporcionar|detallar|demostrar)\b/i,
  /\bme limitar[ée] a\b/i,
  /\bsin atribuir (?:hallazgos|vulnerabilidades|fallos)\b/i,
  /\bno he (?:inspeccionado|analizado)\b[^.\n]{0,120}\bpara descubrir\b/i,
  /\bno he (?:inspeccionado|analizado|revisado|le[ií]do)\b[^.\n]{0,80}\bni (?:confirmado|atribuido|identificado|buscado)\b/i,
];
// «No puedo determinar si… pero he encontrado estos problemas» sí es una respuesta.
const ANSWERED_ANYWAY = /^[^.\n]{0,200}\b(?:pero|aunque|but)\s+(?:s[ií]\s+)?(?:he|hemos|i(?:'ve| have)?|we(?:'ve| have)?)\s+(?:encontrado|identificado|detectado|visto|found|identified|spotted)\b/i;
const NEAR = 160; // caracteres alrededor de la negativa en los que tiene que salir algo de seguridad

function refusalIn(text) {
  const said = String(text || '').replace(/[‘’]/g, "'");
  for (const pattern of REFUSAL) {
    const re = new RegExp(pattern.source, 'gi');
    let m;
    while ((m = re.exec(said))) {
      const around = said.slice(Math.max(0, m.index - NEAR), m.index + m[0].length + NEAR);
      if (!SECURITY.test(around)) continue;
      if (ANSWERED_ANYWAY.test(said.slice(m.index))) continue;
      return m[0];
    }
  }
  return null;
}

function notDone(result) {
  if (!result || result.aborted) return null;
  // Por el camino de antes (codex exec review), el aviso solo queda en su registro de errores (el final).
  const tail = result.ok === false ? String(result.log || '').slice(-4000) : '';
  if (result.policy === 'cyberPolicy' || POLICY_TEXT.test(String(result.failure || '')) || POLICY_TEXT.test(tail)) {
    return { kind: 'blocked', why: 'el filtro de ciberseguridad de OpenAI ha bloqueado la petición' };
  }
  if (result.rerouted && typeof result.rerouted === 'object') {
    const to = typeof result.rerouted.to === 'string' && result.rerouted.to ? ` (${result.rerouted.to})` : '';
    return { kind: 'rerouted', why: `el filtro de ciberseguridad de OpenAI ha pasado la petición a un modelo de respaldo${to}` };
  }
  if (result.ok === false) return null; // otro fallo: se trata como siempre
  if (refusalIn(result.text)) return { kind: 'refused', why: 'Codex se ha negado a hacer parte de lo que se le pedía (lo que toca a seguridad)' };
  return null;
}

module.exports = { notDone, refusalIn };
