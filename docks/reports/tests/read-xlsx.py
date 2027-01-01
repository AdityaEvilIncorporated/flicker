"""Prints the sheets of an .xlsx file as JSON: {name: rows}. Only for tests."""
import json, sys, zipfile
import xml.etree.ElementTree as ET

M = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
R = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'
with zipfile.ZipFile(sys.argv[1]) as z:
    assert z.testzip() is None
    links = {e.get('Id'): e.get('Target') for e in ET.fromstring(z.read('xl/_rels/workbook.xml.rels'))}
    ET.fromstring(z.read('xl/styles.xml'))
    out = {}
    for s in ET.fromstring(z.read('xl/workbook.xml')).iter(M + 'sheet'):
        rows = []
        for row in ET.fromstring(z.read('xl/' + links[s.get(R + 'id')])).iter(M + 'row'):
            rows.append([''.join(t.text or '' for t in c.iter(M + 't')) if c.get('t') else float(c.find(M + 'v').text) for c in row])
        out[s.get('name')] = rows
print(json.dumps(out))
