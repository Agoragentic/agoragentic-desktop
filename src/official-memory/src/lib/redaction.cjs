'use strict';

const { fail } = require('./errors.cjs');

const REDACTED = '[REDACTED]';
const REDACTED_PRIVATE_KEY = '[REDACTED:PRIVATE_KEY]';

const FORBIDDEN_CAPTURE_KEYS = new Set([
  'transcript',
  'conversation',
  'messages',
  'prompt',
  'completion',
  'rawresponse',
  'rawoutput',
  'rawtoolresponse',
  'toolresponse',
  'tooloutput',
  'toolcall',
  'stdout',
  'stderr',
]);

const SAFE_CAPTURE_KEYS = new Set([
  'messagecount',
  'rawtoolresponsedigest',
  'rawtoolresponsehash',
  'toolcallid',
  'toolresultdigest',
  'toolresulthash',
  'transcriptdigest',
  'transcripthash',
]);

const SAFE_SECRET_KEYS = new Set([
  'inputtokens',
  'outputtokens',
  'tokencount',
  'tokenbudget',
  'tokenestimate',
  'tokenlimit',
  'tokenusage',
  'totaltokens',
]);

function normalizedKey(key) {
  return String(key).toLowerCase().replace(/[^a-z0-9]/g, '');
}

function keyTokens(key) {
  return String(key)
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function isSecretKey(key) {
  const normalized = normalizedKey(key);
  if (SAFE_SECRET_KEYS.has(normalized)) {
    return false;
  }
  if (normalized === 'accountkey' || normalized === 'sharedaccesssignature') {
    return true;
  }
  const tokens = new Set(keyTokens(key));
  return (
    tokens.has('authorization') ||
    tokens.has('cookie') ||
    tokens.has('credential') ||
    tokens.has('credentials') ||
    tokens.has('password') ||
    tokens.has('passwd') ||
    tokens.has('secret') ||
    tokens.has('token') ||
    (tokens.has('api') && tokens.has('key')) ||
    (tokens.has('access') && tokens.has('key')) ||
    (tokens.has('private') && tokens.has('key')) ||
    normalized.endsWith('apikey') ||
    normalized.endsWith('accesstoken') ||
    normalized.endsWith('privatekey')
  );
}

function redactAzureSasSignatures(input) {
  return input.replace(/[^\s"'<>]+/g, (token) => {
    const lower = token.toLowerCase();
    const azureStorageUrl =
      /(?:blob|file|queue|table)\.core\.windows\.net/.test(lower);
    const azureSasShape =
      /(?:^|[?&;])sv=/.test(lower) &&
      /(?:^|[?&;])se=/.test(lower) &&
      /(?:^|[?&;])sig=/.test(lower);
    if (!azureStorageUrl && !azureSasShape) {
      return token;
    }
    return token.replace(
      /([?&;]sig=)[^&;\s"'<>]+/gi,
      `$1${REDACTED}`,
    );
  });
}

// Return the index just past a quoted shell argument, or -1 when there is no
// closing quote before the line ends. Quotes and escapes are handled in one
// pass so arbitrary input is linear, never a backtracking regex.
function quotedArgumentEnd(source, start) {
  const quote = source[start];
  let index = start + 1;
  while (index < source.length) {
    const character = source[index];
    if (character === '\\') {
      const escaped = source[index + 1];
      if (escaped === undefined || escaped === '\r' || escaped === '\n') {
        return -1;
      }
      index += 2;
      continue;
    }
    if (quote === '"' && character === '`') {
      if (index + 1 >= source.length) return -1;
      index += 2;
      continue;
    }
    if (character === quote) {
      if (quote === "'" && source[index + 1] === "'") {
        index += 2;
        continue;
      }
      return index + 1;
    }
    if (character === '\r' || character === '\n') return -1;
    index += 1;
  }
  return -1;
}

// End of a shell argument value: a quoted value or an unquoted token (comma
// and the shell command separators end an unquoted credential value).
function curlCredentialValueEnd(source, start) {
  if (start >= source.length) return -1;
  if (source[start] === '"' || source[start] === "'") {
    const quotedEnd = quotedArgumentEnd(source, start);
    if (quotedEnd !== -1) return quotedEnd;
  }
  let index = start;
  while (index < source.length && !/[ \t\r\n,;|&]/.test(source[index])) {
    index += 1;
  }
  return index > start ? index : -1;
}

// Find the first top-level `-u`/`--user` value in one curl invocation. The
// previous regex repeated ambiguous quoted alternatives and backtracked
// exponentially on runs of quotes; walking the command keeps every branch
// strictly forward.
function findCurlUserCredential(source, start) {
  for (let index = start; index < source.length;) {
    const character = source[index];
    if (
      character === '\r'
      || character === '\n'
      || character === ';'
      || character === '|'
      || character === '&'
    ) {
      return null;
    }
    if (character === '"' || character === "'") {
      const end = quotedArgumentEnd(source, index);
      if (end !== -1) {
        index = end;
        continue;
      }
      index += 1;
      continue;
    }
    if (
      character === '-'
      && index > start
      && (source[index - 1] === ' ' || source[index - 1] === '\t')
    ) {
      const candidate = source.slice(index, index + 6).toLowerCase();
      const flagLength = candidate.startsWith('--user')
        ? 6
        : candidate.startsWith('-u') ? 2 : 0;
      if (flagLength) {
        const afterFlag = index + flagLength;
        let valueIndex = afterFlag;
        while (
          valueIndex < source.length
          && (source[valueIndex] === ' ' || source[valueIndex] === '\t')
        ) {
          valueIndex += 1;
        }
        const whitespaceBeforeValue = valueIndex > afterFlag;
        const firstValueIndex = valueIndex;
        const hasEquals = source[valueIndex] === '=';
        if (hasEquals) {
          valueIndex += 1;
          while (
            valueIndex < source.length
            && (source[valueIndex] === ' ' || source[valueIndex] === '\t')
          ) {
            valueIndex += 1;
          }
        }
        if (hasEquals || whitespaceBeforeValue) {
          const end = curlCredentialValueEnd(source, valueIndex);
          if (end !== -1) return { start: valueIndex, end };
          // Preserve the old matcher's fallback for `-u = <empty>`: the
          // whitespace can be the separator and `=` the unquoted value.
          if (hasEquals && whitespaceBeforeValue) {
            const equalsEnd = curlCredentialValueEnd(source, firstValueIndex);
            if (equalsEnd !== -1) return { start: firstValueIndex, end: equalsEnd };
          }
        }
      }
    }
    index += 1;
  }
  return null;
}

const CURL_COMMAND = /\bcurl(?:\.exe)?\b/gi;

function redactCurlUserCredentials(input) {
  const source = String(input);
  let output = '';
  let copied = 0;
  CURL_COMMAND.lastIndex = 0;
  let match;
  while ((match = CURL_COMMAND.exec(source))) {
    const credential = findCurlUserCredential(source, CURL_COMMAND.lastIndex);
    if (!credential) continue;
    output += source.slice(copied, credential.start) + REDACTED;
    copied = credential.end;
    CURL_COMMAND.lastIndex = credential.end;
  }
  return copied === 0 ? source : output + source.slice(copied);
}

function transformPowerShellCommandSegments(input, transform) {
  let output = '';
  let segmentStart = 0;
  let quote = '';
  let hereStringQuote = '';
  let blockComment = false;
  let parenthesisDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;

  const atTopLevel = () =>
    parenthesisDepth === 0 && bracketDepth === 0 && braceDepth === 0;
  const appendSegment = (end, separatorLength) => {
    output += transform(input.slice(segmentStart, end));
    output += input.slice(end, end + separatorLength);
    segmentStart = end + separatorLength;
  };

  for (let index = 0; index < input.length; ) {
    const character = input[index];
    const next = input[index + 1];

    if (hereStringQuote) {
      const atLineStart =
        index === 0 || input[index - 1] === '\n' || input[index - 1] === '\r';
      if (atLineStart) {
        let marker = index;
        while (input[marker] === ' ' || input[marker] === '\t') {
          marker += 1;
        }
        if (input[marker] === hereStringQuote && input[marker + 1] === '@') {
          let afterMarker = marker + 2;
          while (input[afterMarker] === ' ' || input[afterMarker] === '\t') {
            afterMarker += 1;
          }
          if (
            afterMarker === input.length ||
            input[afterMarker] === '\r' ||
            input[afterMarker] === '\n'
          ) {
            hereStringQuote = '';
            index = marker + 2;
            continue;
          }
        }
      }
      index += 1;
      continue;
    }

    if (blockComment) {
      if (character === '#' && next === '>') {
        blockComment = false;
        index += 2;
      } else {
        index += 1;
      }
      continue;
    }

    if (quote === "'") {
      if (character === "'" && next === "'") {
        index += 2;
      } else if (character === "'") {
        quote = '';
        index += 1;
      } else {
        index += 1;
      }
      continue;
    }

    if (quote === '"') {
      if (character === '`' && next !== undefined) {
        index += next === '\r' && input[index + 2] === '\n' ? 3 : 2;
      } else if (character === '"') {
        quote = '';
        index += 1;
      } else {
        index += 1;
      }
      continue;
    }

    if (character === '<' && next === '#') {
      blockComment = true;
      index += 2;
      continue;
    }
    if (character === '#') {
      while (
        index < input.length &&
        input[index] !== '\r' &&
        input[index] !== '\n'
      ) {
        index += 1;
      }
      continue;
    }
    if (character === '`' && next !== undefined) {
      index += next === '\r' && input[index + 2] === '\n' ? 3 : 2;
      continue;
    }

    if (
      character === '@' &&
      (next === '"' || next === "'") &&
      (index === 0 || /[\s=(:,+]/u.test(input[index - 1]))
    ) {
      let afterMarker = index + 2;
      while (input[afterMarker] === ' ' || input[afterMarker] === '\t') {
        afterMarker += 1;
      }
      if (
        afterMarker === input.length ||
        input[afterMarker] === '\r' ||
        input[afterMarker] === '\n'
      ) {
        hereStringQuote = next;
        index += 2;
        continue;
      }
    }

    if (character === "'" || character === '"') {
      quote = character;
      index += 1;
      continue;
    }
    if (character === '(') {
      parenthesisDepth += 1;
      index += 1;
      continue;
    }
    if (character === '[') {
      bracketDepth += 1;
      index += 1;
      continue;
    }
    if (character === '{') {
      braceDepth += 1;
      index += 1;
      continue;
    }
    if (character === ')') {
      parenthesisDepth = Math.max(0, parenthesisDepth - 1);
      index += 1;
      continue;
    }
    if (character === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      index += 1;
      continue;
    }
    if (character === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      index += 1;
      continue;
    }

    if (character === ';' && atTopLevel()) {
      appendSegment(index, 1);
      index += 1;
      continue;
    }
    if ((character === '\r' || character === '\n') && atTopLevel()) {
      const separatorLength =
        character === '\r' && next === '\n' ? 2 : 1;
      appendSegment(index, separatorLength);
      index += separatorLength;
      continue;
    }

    index += 1;
  }

  output += transform(input.slice(segmentStart));
  return output;
}

function powerShellTopLevelWords(input) {
  const words = [];
  let wordStart = -1;
  let quote = '';
  let parenthesisDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;

  const atTopLevel = () =>
    parenthesisDepth === 0 && bracketDepth === 0 && braceDepth === 0;
  const finishWord = (end) => {
    if (wordStart !== -1) {
      words.push(input.slice(wordStart, end));
      wordStart = -1;
    }
  };

  for (let index = 0; index <= input.length; ) {
    if (index === input.length) {
      finishWord(index);
      break;
    }

    const character = input[index];
    const next = input[index + 1];
    if (!quote && atTopLevel() && /\s/u.test(character)) {
      finishWord(index);
      index += 1;
      continue;
    }
    if (wordStart === -1) {
      wordStart = index;
    }

    if (quote === "'") {
      if (character === "'" && next === "'") {
        index += 2;
      } else {
        if (character === "'") {
          quote = '';
        }
        index += 1;
      }
      continue;
    }
    if (quote === '"') {
      if (character === '`' && next !== undefined) {
        index += 2;
      } else {
        if (character === '"') {
          quote = '';
        }
        index += 1;
      }
      continue;
    }
    if (character === '`' && next !== undefined) {
      index += 2;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
    } else if (character === '(') {
      parenthesisDepth += 1;
    } else if (character === '[') {
      bracketDepth += 1;
    } else if (character === '{') {
      braceDepth += 1;
    } else if (character === ')') {
      parenthesisDepth = Math.max(0, parenthesisDepth - 1);
    } else if (character === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
    } else if (character === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
    }
    index += 1;
  }

  return words;
}

function powerShellEnvironmentName(word) {
  let value = String(word || '').trim();
  if (
    value.length >= 2 &&
    (value[0] === "'" || value[0] === '"') &&
    value[value.length - 1] === value[0]
  ) {
    value = value.slice(1, -1);
  }
  const match = /^Env:[\\/]?([A-Za-z_][A-Za-z0-9_.#-]{0,127})$/iu.exec(
    value,
  );
  return match ? match[1] : null;
}

function powerShellSetterTargetNames(input) {
  const words = powerShellTopLevelWords(input);
  const names = [];
  let sawNamedPath = false;

  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    const attached = /^-(?:Literal)?Path=(.*)$/iu.exec(word);
    if (attached) {
      sawNamedPath = true;
      const targetWord = attached[1] || words[index + 1];
      const name = powerShellEnvironmentName(targetWord);
      if (name) {
        names.push(name);
      }
      continue;
    }
    if (!/^-(?:Literal)?Path$/iu.test(word)) {
      continue;
    }

    sawNamedPath = true;
    let targetIndex = index + 1;
    if (words[targetIndex] === '=') {
      targetIndex += 1;
    }
    let targetWord = words[targetIndex];
    if (targetWord && targetWord.startsWith('=')) {
      targetWord = targetWord.slice(1) || words[targetIndex + 1];
    }
    const name = powerShellEnvironmentName(targetWord);
    if (name) {
      names.push(name);
    }
  }

  if (sawNamedPath) {
    return names;
  }
  const positionalName = powerShellEnvironmentName(words[0]);
  return positionalName ? [positionalName] : [];
}

function exposePowerShellQuotedCommandInvocations(input) {
  return input.replace(
    /(&\s*)(["'])((?:[A-Za-z0-9_.-]+\\)?(?:Set-Item|Set-Content|New-Item|si|sc|ni)|Invoke-Expression|iex)\2/giu,
    '$1$3',
  );
}

function normalizePowerShellDetectionText(input) {
  return exposePowerShellQuotedCommandInvocations(
    input
      .replace(/`(?:\r\n|\r|\n)[ \t]*/gu, '')
      .replace(/`([\s\S])/gu, '$1'),
  );
}

function powerShellExecutableCodeShadow(input) {
  let output = '';
  let quote = '';
  let hereStringQuote = '';
  let blockComment = false;
  let lineComment = false;
  let bracedVariableDepth = 0;

  const masked = (character) =>
    character === '\r' || character === '\n' ? character : ' ';

  for (let index = 0; index < input.length; ) {
    const character = input[index];
    const next = input[index + 1];

    if (hereStringQuote) {
      const atLineStart =
        index === 0 || input[index - 1] === '\n' || input[index - 1] === '\r';
      if (atLineStart) {
        let marker = index;
        while (input[marker] === ' ' || input[marker] === '\t') {
          marker += 1;
        }
        if (input[marker] === hereStringQuote && input[marker + 1] === '@') {
          let afterMarker = marker + 2;
          while (input[afterMarker] === ' ' || input[afterMarker] === '\t') {
            afterMarker += 1;
          }
          if (
            afterMarker === input.length ||
            input[afterMarker] === '\r' ||
            input[afterMarker] === '\n'
          ) {
            output += input
              .slice(index, marker + 2)
              .split('')
              .map(masked)
              .join('');
            index = marker + 2;
            hereStringQuote = '';
            continue;
          }
        }
      }
      output += masked(character);
      index += 1;
      continue;
    }

    if (blockComment) {
      output += masked(character);
      if (character === '#' && next === '>') {
        output += masked(next);
        index += 2;
        blockComment = false;
      } else {
        index += 1;
      }
      continue;
    }

    if (lineComment) {
      output += masked(character);
      index += 1;
      if (character === '\r' || character === '\n') {
        lineComment = false;
      }
      continue;
    }

    if (quote === "'") {
      if (character === "'" && next === "'") {
        output += '  ';
        index += 2;
      } else if (character === "'") {
        output += ' ';
        quote = '';
        index += 1;
      } else {
        output += masked(character);
        index += 1;
      }
      continue;
    }
    if (quote === '"') {
      if (character === '`' && next !== undefined) {
        output += masked(character);
        output += masked(next);
        index += 2;
      } else if (character === '"') {
        output += ' ';
        quote = '';
        index += 1;
      } else {
        output += masked(character);
        index += 1;
      }
      continue;
    }

    if (bracedVariableDepth > 0) {
      output += character;
      if (character === '{') {
        bracedVariableDepth += 1;
      } else if (character === '}') {
        bracedVariableDepth -= 1;
      }
      index += 1;
      continue;
    }

    if (character === '<' && next === '#') {
      output += '  ';
      index += 2;
      blockComment = true;
      continue;
    }
    if (character === '#') {
      output += ' ';
      index += 1;
      lineComment = true;
      continue;
    }
    if (character === '`' && next !== undefined) {
      output += character;
      output += next;
      index += 2;
      continue;
    }
    if (character === '$' && next === '{') {
      output += '${';
      index += 2;
      bracedVariableDepth = 1;
      continue;
    }
    if (
      character === '@' &&
      (next === "'" || next === '"') &&
      (index === 0 || /[\s=(:,+]/u.test(input[index - 1]))
    ) {
      let afterMarker = index + 2;
      while (input[afterMarker] === ' ' || input[afterMarker] === '\t') {
        afterMarker += 1;
      }
      if (
        afterMarker === input.length ||
        input[afterMarker] === '\r' ||
        input[afterMarker] === '\n'
      ) {
        output += '  ';
        index += 2;
        hereStringQuote = next;
        continue;
      }
    }
    if (character === "'" || character === '"') {
      quote = character;
      output += ' ';
      index += 1;
      continue;
    }
    output += character;
    index += 1;
  }

  return output;
}

function powerShellDirectAssignmentNames(input) {
  const names = [];
  const pattern =
    /(?:\$env:([A-Za-z_][A-Za-z0-9_]*)|\$\{env:([^}\r\n]{1,256})\})\s*(?:\?\?|[-+*\/%&|^])?=/giu;
  let match;
  while ((match = pattern.exec(input)) !== null) {
    names.push(String(match[1] || match[2]).trim());
  }
  return names;
}

function isLiteralPowerShellEnvironmentName(name) {
  return /^[A-Za-z_][A-Za-z0-9_.#-]{0,127}$/u.test(String(name));
}

function powerShellProviderTargetNames(input) {
  const names = [];
  const pattern =
    /(?:^|[\s;|&{}(),])Env:[\\/]?([A-Za-z_][A-Za-z0-9_.#-]{0,127})(?=$|[\s;|&{}(),])/giu;
  let match;
  while ((match = pattern.exec(input)) !== null) {
    names.push(match[1]);
  }
  return names;
}

function unquotePowerShellWord(word) {
  const value = String(word || '').trim();
  if (
    value.length >= 2 &&
    (value[0] === "'" || value[0] === '"') &&
    value[value.length - 1] === value[0]
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function powerShellAliasTargetsMutator(input, codeShadow) {
  if (
    !hasPowerShellCommandSignal(
      codeShadow,
      'Set-Alias|New-Alias|sal',
    )
  ) {
    return false;
  }

  const words = powerShellTopLevelWords(
    input.trim().replace(/^&\s*/u, ''),
  );
  const commandIndex = words.findIndex((word) =>
    /^(?:[A-Za-z0-9_.-]+\\)?(?:Set-Alias|New-Alias|sal)$/iu.test(
      unquotePowerShellWord(word),
    ),
  );
  if (commandIndex === -1) {
    return true;
  }

  const positional = [];
  let namedTarget = '';
  for (let index = commandIndex + 1; index < words.length; index += 1) {
    const attached =
      /^-(?:Value|Definition)(?::|=)(.*)$/iu.exec(words[index]);
    if (attached) {
      namedTarget = attached[1] || words[index + 1] || '';
      break;
    }
    if (/^-(?:Value|Definition)$/iu.test(words[index])) {
      namedTarget = words[index + 1] || '';
      break;
    }
    if (!words[index].startsWith('-')) {
      positional.push(words[index]);
    }
  }

  const target = unquotePowerShellWord(namedTarget || positional[1]);
  return /^(?:[A-Za-z0-9_.-]+\\)?(?:Set-Item|Set-Content|New-Item|si|sc|ni)$/iu.test(
    target,
  );
}

function hasPowerShellAliasProviderMutation(input, codeShadow) {
  if (
    !hasPowerShellCommandSignal(
      codeShadow,
      'Set-Item|New-Item|si|ni',
    )
  ) {
    return false;
  }

  const candidate = input.trim().replace(/^&\s*/u, '');
  const command =
    /^(?:[A-Za-z0-9_.-]+\\)?(?:Set-Item|New-Item|si|ni)(?=$|\s)/iu.exec(
      candidate,
    );
  if (!command) {
    return true;
  }
  const target = unquotePowerShellWord(
    powerShellSetterPathWord(candidate.slice(command[0].length)),
  );
  return /^Alias:[\\/]?[A-Za-z_][A-Za-z0-9_.#-]{0,127}$/iu.test(target);
}

function hasPowerShellEnvironmentDriveLocation(input) {
  return /(?:^|[\r\n;|&{}()])\s*(?:Push-Location|Set-Location|pushd|cd|sl)(?=$|\s)[^;\r\n|&]*\bEnv:[\\/]?(?=$|[\s;|&])/iu.test(
    input,
  );
}

function hasPowerShellExecutionApi(input) {
  return (
    /\[\s*(?:System\s*\.\s*)?ScriptBlock(?:\s*,[^\]]+)?\]\s*::\s*Create\s*\(/iu.test(
      input,
    ) ||
    /(?:\.|\b)InvokeScript\s*\(/iu.test(input)
  );
}

function powerShellSetterPathWord(input) {
  const words = powerShellTopLevelWords(input);
  for (let index = 0; index < words.length; index += 1) {
    const attached = /^-(?:Literal)?Path(?::|=)(.*)$/iu.exec(words[index]);
    if (attached) {
      return attached[1] || words[index + 1] || null;
    }
    if (!/^-(?:Literal)?Path$/iu.test(words[index])) {
      continue;
    }
    let targetIndex = index + 1;
    if (words[targetIndex] === '=') {
      targetIndex += 1;
    }
    let target = words[targetIndex] || null;
    if (target && target.startsWith('=')) {
      target = target.slice(1) || words[targetIndex + 1] || null;
    }
    return target;
  }
  return words[0] && !words[0].startsWith('-') ? words[0] : null;
}

function hasPowerShellCommandSignal(input, commands) {
  const pattern = new RegExp(
    String.raw`(?:^|[\r\n;|&{}()])\s*(?:&\s*)?(?:[A-Za-z0-9_.-]+\\)?(?:${commands})(?=$|[\s;|&{}()])`,
    'iu',
  );
  return pattern.test(input);
}

function isSimplePowerShellDirectAssignment(input, names) {
  if (names.length !== 1 || !isLiteralPowerShellEnvironmentName(names[0])) {
    return false;
  }
  return /^\s*(?:\$env:[A-Za-z_][A-Za-z0-9_]*|\$\{env:[A-Za-z_][A-Za-z0-9_.#-]{0,127}\})\s*(?:\?\?|[-+*\/%&|^])?=[^;\r\n|&]*\s*$/iu.test(
    input,
  );
}

function simplePowerShellSetterTarget(input, codeShadow) {
  const code = codeShadow.trim().replace(/^&\s*/u, '');
  if (/[;\r\n|&]/u.test(code)) {
    return null;
  }

  const candidate = input.trim().replace(/^&\s*/u, '');
  const command =
    /^(?:[A-Za-z0-9_.-]+\\)?(?:Set-Item|Set-Content|New-Item|si|sc|ni)(?=$|\s)/iu.exec(
      candidate,
    );
  if (!command) {
    return null;
  }
  const argumentsText = candidate.slice(command[0].length);
  const argumentsCode = code.slice(command[0].length);
  if (/\$|(?:^|\s)@[A-Za-z_][A-Za-z0-9_]*/u.test(argumentsCode)) {
    return null;
  }
  const targetWord = powerShellSetterPathWord(argumentsText);
  if (!targetWord) {
    return null;
  }

  const environmentName = powerShellEnvironmentName(targetWord);
  if (environmentName) {
    return { environmentName, literalTarget: true };
  }

  let literalTarget = String(targetWord).trim();
  if (
    literalTarget.length >= 2 &&
    (literalTarget[0] === "'" || literalTarget[0] === '"') &&
    literalTarget[literalTarget.length - 1] === literalTarget[0]
  ) {
    literalTarget = literalTarget.slice(1, -1);
  }
  if (
    literalTarget.length === 0 ||
    /^Env\s*:/iu.test(literalTarget) ||
    /[$@()+{},]/u.test(literalTarget)
  ) {
    return null;
  }
  return { environmentName: null, literalTarget: true };
}

function simplePowerShellEnvironmentSetterName(input, codeShadow) {
  if (/[;\r\n|&]/u.test(codeShadow)) {
    return null;
  }
  const match =
    /::\s*SetEnvironmentVariable\s*\(\s*(?:"([A-Za-z_][A-Za-z0-9_.#-]{0,127})"|'([A-Za-z_][A-Za-z0-9_.#-]{0,127})')\s*,/iu.exec(
      input,
    );
  const name = match && (match[1] || match[2]);
  if (!name || !isLiteralPowerShellEnvironmentName(name)) {
    return null;
  }
  const valueExpression = input.slice(match[0].length);
  return valueExpression.includes('$') ? null : name;
}

function classifyPowerShellCommandSegment(input) {
  const detectionText = normalizePowerShellDetectionText(input);
  const codeShadow = normalizePowerShellDetectionText(
    powerShellExecutableCodeShadow(
      exposePowerShellQuotedCommandInvocations(input),
    ),
  );
  const directNames = powerShellDirectAssignmentNames(codeShadow);
  const providerTargetNames = powerShellProviderTargetNames(codeShadow);
  const setterSignal = hasPowerShellCommandSignal(
    codeShadow,
    'Set-Item|Set-Content|New-Item|si|sc|ni',
  );
  const environmentSetterSignal =
    /::\s*SetEnvironmentVariable/iu.test(codeShadow);
  const invokeExpressionSignal = hasPowerShellCommandSignal(
    codeShadow,
    'Invoke-Expression|iex',
  );
  const dynamicInvocationSignal =
    /(?:^|[\r\n;|&{}()])\s*&\s*(?:\$|\()/u.test(codeShadow);
  const aliasMutationSignal = powerShellAliasTargetsMutator(
    detectionText,
    codeShadow,
  );
  const aliasProviderMutationSignal = hasPowerShellAliasProviderMutation(
    detectionText,
    codeShadow,
  );
  const environmentDriveLocationSignal =
    hasPowerShellEnvironmentDriveLocation(codeShadow);
  const executionApiSignal = hasPowerShellExecutionApi(codeShadow);

  if (
    directNames.length === 0 &&
    providerTargetNames.length === 0 &&
    !setterSignal &&
    !environmentSetterSignal &&
    !invokeExpressionSignal &&
    !dynamicInvocationSignal &&
    !aliasMutationSignal &&
    !aliasProviderMutationSignal &&
    !environmentDriveLocationSignal &&
    !executionApiSignal
  ) {
    return { kind: 'none', secretTarget: false };
  }
  if (
    invokeExpressionSignal ||
    dynamicInvocationSignal ||
    aliasMutationSignal ||
    aliasProviderMutationSignal ||
    environmentDriveLocationSignal ||
    executionApiSignal
  ) {
    return { kind: 'ambiguous', secretTarget: true };
  }
  if (directNames.length > 0) {
    const directPrefix =
      /^\s*(?:\$env:[A-Za-z_][A-Za-z0-9_]*|\$\{env:[^}\r\n]{1,256}\})\s*(?:\?\?|[-+*\/%&|^])?=\s*/iu.exec(
        detectionText,
      );
    if (
      setterSignal ||
      environmentSetterSignal ||
      !isSimplePowerShellDirectAssignment(codeShadow, directNames) ||
      !directPrefix ||
      detectionText.slice(directPrefix[0].length).includes('$')
    ) {
      return { kind: 'ambiguous', secretTarget: true };
    }
    return {
      kind: 'understood',
      secretTarget: directNames.some((name) => isSecretKey(name)),
    };
  }
  if (setterSignal) {
    const target = simplePowerShellSetterTarget(detectionText, codeShadow);
    if (!target) {
      return { kind: 'ambiguous', secretTarget: true };
    }
    return {
      kind: 'understood',
      secretTarget: Boolean(
        target.environmentName && isSecretKey(target.environmentName),
      ),
    };
  }
  if (!environmentSetterSignal) {
    return {
      kind: 'understood',
      secretTarget: providerTargetNames.some((name) => isSecretKey(name)),
    };
  }
  const environmentName = simplePowerShellEnvironmentSetterName(
    detectionText,
    codeShadow,
  );
  if (!environmentName) {
    return { kind: 'ambiguous', secretTarget: true };
  }
  return {
    kind: 'understood',
    secretTarget: isSecretKey(environmentName),
  };
}

function powerShellEnvironmentMutationMode(input) {
  let mode = 'none';
  transformPowerShellCommandSegments(input, (segment) => {
    const classification = classifyPowerShellCommandSegment(segment);
    if (classification.kind === 'ambiguous') {
      mode = 'ambiguous';
    } else if (classification.kind === 'understood' && mode === 'none') {
      mode = 'understood';
    }
    return segment;
  });
  return mode;
}

function redactPowerShellCommandSegment(segment) {
  const classification = classifyPowerShellCommandSegment(segment);
  return classification.kind === 'ambiguous' || classification.secretTarget
    ? REDACTED
    : segment;
}

function redactPowerShellEnvironmentSecrets(input) {
  if (powerShellEnvironmentMutationMode(input) === 'ambiguous') {
    return REDACTED;
  }
  return transformPowerShellCommandSegments(
    input,
    redactPowerShellCommandSegment,
  );
}

function isForbiddenCaptureKey(key) {
  const normalized = normalizedKey(key);
  if (SAFE_CAPTURE_KEYS.has(normalized)) {
    return false;
  }
  if (FORBIDDEN_CAPTURE_KEYS.has(normalized)) {
    return true;
  }
  const tokens = new Set(keyTokens(key));
  const hasAny = (...values) => values.some((value) => tokens.has(value));
  return (
    normalized.includes('transcript') ||
    normalized.includes('rawtoolresponse') ||
    normalized.includes('rawtooloutput') ||
    normalized.includes('toolresponse') ||
    normalized.includes('tooloutput') ||
    normalized.includes('toolresult') ||
    normalized.includes('assistantmessage') ||
    normalized.endsWith('messages') ||
    normalized.includes('conversationhistory') ||
    normalized.includes('chathistory') ||
    normalized === 'conversations' ||
    normalized.startsWith('rawprompt') ||
    normalized === 'prompts' ||
    normalized.startsWith('rawcompletion') ||
    normalized === 'completions' ||
    normalized.startsWith('rawresponse') ||
    normalized.startsWith('assistantresponse') ||
    normalized === 'responses' ||
    normalized.startsWith('rawoutput') ||
    normalized.startsWith('fulloutput') ||
    normalized.startsWith('commandoutput') ||
    normalized === 'outputs' ||
    normalized.startsWith('stdout') ||
    normalized.endsWith('stdout') ||
    normalized.startsWith('stderr') ||
    normalized.endsWith('stderr') ||
    normalized === 'response' ||
    normalized === 'output' ||
    normalized === 'prompttext' ||
    normalized === 'promptbody' ||
    normalized === 'userprompt' ||
    normalized === 'completiontext' ||
    normalized === 'completionbody' ||
    tokens.has('stdout') ||
    tokens.has('stderr') ||
    (tokens.has('tool') && hasAny('calls', 'response', 'responses', 'output', 'outputs', 'result', 'results')) ||
    (tokens.has('raw') && hasAny('result', 'results', 'response', 'responses', 'output', 'outputs', 'prompt', 'prompts', 'completion', 'completions')) ||
    (tokens.has('full') && hasAny('response', 'responses', 'output', 'outputs', 'result', 'results', 'message', 'messages')) ||
    (hasAny('conversation', 'chat', 'message', 'messages') &&
      hasAny('log', 'logs', 'history', 'text', 'body', 'json', 'excerpt')) ||
    (tokens.has('assistant') &&
      hasAny('chat', 'message', 'messages', 'response', 'responses') &&
      hasAny('log', 'logs', 'history', 'text', 'body', 'json', 'excerpt'))
  );
}

function assertNoRawCapture(value, path = '$', seen = new Set()) {
  if (value === null || value === undefined || typeof value !== 'object') {
    return;
  }
  if (seen.has(value)) {
    fail('CYCLIC_VALUE', `Input contains a cycle at ${path}.`);
  }
  seen.add(value);

  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoRawCapture(item, `${path}[${index}]`, seen));
  } else {
    for (const [key, item] of Object.entries(value)) {
      if (isForbiddenCaptureKey(key)) {
        fail(
          'RAW_CAPTURE_FORBIDDEN',
          `Raw transcript/tool capture field "${key}" is forbidden at ${path}.`,
        );
      }
      assertNoRawCapture(item, `${path}.${key}`, seen);
    }
  }

  seen.delete(value);
}

function redactString(input) {
  let value = String(input).normalize('NFC');

  value = value.replace(
    /-----BEGIN(?: [A-Z0-9]+)* PRIVATE KEY-----[\s\S]*?-----END(?: [A-Z0-9]+)* PRIVATE KEY-----/gi,
    REDACTED_PRIVATE_KEY,
  );
  value = value.replace(
    /(\bAuthorization\s*:\s*)[^\r\n]+/gi,
    `$1${REDACTED}`,
  );
  value = value.replace(
    /(\b(?:Cookie|Set-Cookie)\s*:\s*)[^\r\n]+/gi,
    `$1${REDACTED}`,
  );
  value = value.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/gi, `Bearer ${REDACTED}`);
  value = value.replace(/\b(?:sk|rk)[_-][A-Za-z0-9_-]{16,}\b/g, REDACTED);
  value = value.replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/gi, REDACTED);
  value = value.replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/gi, REDACTED);
  value = value.replace(/\bnpm_[A-Za-z0-9]{20,}\b/gi, REDACTED);
  value = value.replace(/\bAIza[0-9A-Za-z_-]{30,}\b/g, REDACTED);
  value = value.replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/gi, REDACTED);
  value = value.replace(/\bAKIA[0-9A-Z]{16}\b/g, REDACTED);
  value = value.replace(
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    REDACTED,
  );
  value = value.replace(
    /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^@\s/]+)@/gi,
    `$1${REDACTED}:${REDACTED}@`,
  );
  value = redactAzureSasSignatures(value);
  value = redactPowerShellEnvironmentSecrets(value);
  value = redactCurlUserCredentials(value);
  value = value.replace(
    /(^|[\s,;])(--)([A-Za-z][A-Za-z0-9_.-]{1,100})(\s+)("[^"\r\n]*"|'[^'\r\n]*'|[^\s,;\r\n]+)/gmu,
    (match, prefix, flag, name, separator) =>
      isSecretKey(name) ? `${prefix}${flag}${name}${separator}${REDACTED}` : match,
  );
  value = value.replace(
    /(^|[\s,;])(--?)?([A-Za-z][A-Za-z0-9_.-]{1,100})(\s*[:=]\s*)("[^"\r\n]*"|'[^'\r\n]*'|[^\s,;\r\n]+)/gmu,
    (match, prefix, flag = '', name, separator) =>
      isSecretKey(name) ? `${prefix}${flag}${name}${separator}${REDACTED}` : match,
  );
  value = value.replace(
    /(["'])([A-Za-z][A-Za-z0-9_.-]{1,100})\1(\s*:\s*)(["'])([^"'\r\n]*)\4/gu,
    (match, keyQuote, name, separator) =>
      isSecretKey(name)
        ? `${keyQuote}${name}${keyQuote}${separator}"${REDACTED}"`
        : match,
  );

  return value;
}

function redactDeep(value, key = '', seen = new Set()) {
  if (value === null || value === undefined) {
    return value;
  }

  if (isSecretKey(key)) {
    return REDACTED;
  }

  if (typeof value === 'string') {
    return redactString(value);
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }

  if (typeof value !== 'object') {
    fail('INVALID_JSON_VALUE', `Unsupported value type during redaction: ${typeof value}.`);
  }

  if (seen.has(value)) {
    fail('CYCLIC_VALUE', 'Input contains a cycle and cannot be redacted.');
  }
  seen.add(value);

  let result;
  if (Array.isArray(value)) {
    result = value.map((item) => redactDeep(item, '', seen));
  } else {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      fail('INVALID_JSON_VALUE', 'Only plain JSON objects may be persisted.');
    }
    result = {};
    for (const [childKey, childValue] of Object.entries(value)) {
      result[childKey] = redactDeep(childValue, childKey, seen);
    }
  }

  seen.delete(value);
  return result;
}

module.exports = {
  REDACTED,
  REDACTED_PRIVATE_KEY,
  assertNoRawCapture,
  isForbiddenCaptureKey,
  isSecretKey,
  keyTokens,
  redactDeep,
  redactString,
};
