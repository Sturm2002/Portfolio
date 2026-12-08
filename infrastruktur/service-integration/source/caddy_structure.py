"""Conservative Caddyfile screening, not a substitute for Caddy's parser."""
import json
import re
import shlex


def safe_snapshot(source, active, hostname):
    encoded = json.dumps(active, ensure_ascii=False)
    if hostname.lower() in (source + '\n' + encoded).lower():
        return False
    # Dynamic substitution, heredocs and snippets cannot be resolved safely here.
    if '{$' in source or '<<' in source or '`' in source:
        return False
    try:
        lexer = shlex.shlex(source, posix=True, punctuation_chars='{}')
        lexer.whitespace_split = True
        lexer.commenters = '#'
        tokens = []
        for token in lexer:
            tokens.extend(token if all(ch in '{}' for ch in token) else [token])
    except ValueError:
        return False
    depth = 0
    header = []
    for token in tokens:
        if token.lower() == 'import':
            return False
        if token == '{':
            if depth == 0:
                if not header:
                    return False
                for item in header:
                    for site in item.split(','):
                        if not site:
                            continue
                        if '*' in site or site.startswith((':', '(', '/')) or '{' in site or '}' in site:
                            return False
                header = []
            depth += 1
        elif token == '}':
            depth -= 1
            if depth < 0:
                return False
        elif '{' in token or '}' in token:
            return False
        elif depth == 0:
            header.append(token)
    if depth or header:
        return False

    def active_safe(value, key=''):
        if isinstance(value, dict):
            return all(active_safe(v, k) for k, v in value.items())
        if isinstance(value, list):
            return all(active_safe(v, key) for v in value)
        if isinstance(value, str) and '*' in value:
            return key == 'path'
        return True
    return active_safe(active)
