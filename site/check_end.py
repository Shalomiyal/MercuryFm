with open(r'E:\KenWeb\MercuryFm\site\src\components\ShiftBanner.jsx', 'r', encoding='utf-8') as f:
    content = f.read()

lines = content.splitlines(keepends=True)
for i, line in enumerate(lines[-10:], start=len(lines)-9):
    print(f'{len(lines)-9+i+1}: {repr(line)}')