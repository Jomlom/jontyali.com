import glob, json, os, re, sys

CHECK = '--check' in sys.argv
LD = re.compile(r'^([ \t]*)<script type="application/ld\+json">\n(.*?)\n[ \t]*</script>', re.M | re.S)
IMAGE = r'(<meta property="og:image" content=")[^"]*(">)'

try:
    site = json.load(open('site.json', encoding='utf8'))
except json.JSONDecodeError as error:
    sys.exit(f'site.json line {error.lineno}, column {error.colno}: {error.msg}')

pages = site['pages']
person = {**site['person'], 'description': pages['/']['description'], 'sameAs': list(site['profiles'].values())}
stale, problems = [], []

def read(path):
    if not os.path.exists(path):
        return '', False
    raw = open(path, encoding='utf8', newline='').read()
    return raw.replace('\r\n', '\n'), '\r\n' in raw

def save(path, text):
    old, crlf = read(path)
    if text == old:
        return
    stale.append(path)
    if not CHECK:
        open(path, 'w', encoding='utf8', newline='').write(text.replace('\n', '\r\n') if crlf else text)

def attr(text):
    return text.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;').replace('"', '&quot;')

def fill(path, head, pattern, value):
    head, found = re.subn(pattern, lambda m: m[1] + attr(value) + m[2], head)
    if found != 1:
        problems.append(f'{path}: expected one tag matching {pattern}')
    return head

def structured(head, entry=None, url=None):
    def render(m):
        indent, ld = m[1], json.loads(m[2])
        if ld['@type'] == 'Person':
            ld = {'@context': ld['@context'], **person}
        else:
            if entry:
                if 'headline' in ld:
                    ld['headline'] = re.sub(rf"\s*[-|·]\s*{re.escape(person['name'])}$", '', entry['title'])
                if 'name' in ld:
                    ld['name'] = entry['title']
                ld['url'] = url
                ld['description'] = entry['description']
            for key in ('author', 'mainEntity'):
                if key in ld:
                    ld[key] = person
        body = json.dumps(ld, indent=2, ensure_ascii=False).replace('<', '\\u003c')
        lines = ''.join(indent + line + '\n' for line in body.split('\n'))
        return f'{indent}<script type="application/ld+json">\n{lines}{indent}</script>'
    return LD.sub(render, head)

files = {path.lstrip('/') + 'index.html': path for path in pages}
for file in sorted(set(files) - {f.replace(os.sep, '/') for f in glob.glob('**/*.html', recursive=True)}):
    problems.append(f'{files[file]} is in site.json but {file} does not exist')

for file in sorted(glob.glob('**/*.html', recursive=True)):
    file = file.replace(os.sep, '/')
    if 'node_modules' in file:
        continue
    text, _ = read(file)
    head, rest = text.split('</head>', 1)

    if file in files:
        path = files[file]
        entry = pages[path]
        if not entry.get('title', '').strip() or not entry.get('description', '').strip():
            problems.append(f'{path} needs a title and a description in site.json')
            continue
        url = site['url'] + path
        preview = entry.get('preview') or entry['description']
        head = fill(file, head, r'(<title>).*?(</title>)', entry['title'])
        head = fill(file, head, r'(<meta name="description" content=")[^"]*(">)', entry['description'])
        head = fill(file, head, r'(<link rel="canonical" href=")[^"]*(">)', url)
        head = fill(file, head, r'(<meta property="og:title" content=")[^"]*(">)', entry['title'])
        head = fill(file, head, r'(<meta property="og:description" content=")[^"]*(">)', preview)
        head = fill(file, head, r'(<meta property="og:url" content=")[^"]*(">)', url)
        head = fill(file, head, IMAGE, site['image'])
        head = structured(head, entry, url)
    else:
        # hidden pages/template have no entry
        hidden = 'http-equiv="refresh"' in head or 'content="noindex"' in head
        if not hidden and not file.endswith('project-template.html'):
            problems.append(f'{file} has no entry in site.json')
        head = re.sub(IMAGE, lambda m: m[1] + attr(site['image']) + m[2], head)
        head = structured(head)

    save(file, head + '</head>' + rest)

# sitemap
dates = dict(re.findall(r'<loc>(.*?)</loc>\s*<lastmod>(.*?)</lastmod>', read('sitemap.xml')[0]))
urls = []
for path in pages:
    if pages[path].get('sitemap') is False:
        continue
    url = site['url'] + path
    date = f'    <lastmod>{dates[url]}</lastmod>\n' if url in dates else ''
    urls.append(f'  <url>\n    <loc>{url}</loc>\n{date}  </url>\n')
save('sitemap.xml', '<?xml version="1.0" encoding="UTF-8"?>\n'
     '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + ''.join(urls) + '</urlset>\n')

# llms.txt
def listing(projects):
    return ''.join(
        f"- [{e['llms']['name']}]({site['url']}{path}): {e['llms'].get('note') or e['description']}\n"
        for path, e in pages.items()
        if e.get('llms') and bool(re.match(r'/projects/.+', path)) == projects)

save('llms.txt', f"# {person['name']}\n\n> {site['llms_summary']}\n\n"
     f"Email: {person['email'].removeprefix('mailto:')}\n\n"
     f"## Pages\n\n{listing(False)}\n## Projects\n\n{listing(True)}\n## Profiles\n\n"
     + ''.join(f'- [{name}]({url})\n' for name, url in site['profiles'].items()))

for field in ('title', 'description'):
    seen = {}
    for path, entry in pages.items():
        seen.setdefault(entry.get(field), []).append(path)
    for value, paths in seen.items():
        if len(paths) > 1:
            print(f'note: same {field} on {" and ".join(paths)}')

for path in stale:
    print(('out of date: ' if CHECK else 'updated: ') + path)
for problem in problems:
    print('problem: ' + problem)
sys.exit(1 if problems or (CHECK and stale) else 0)
