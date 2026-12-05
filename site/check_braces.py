with open('src/styles.css', 'r', encoding='utf-8') as f:
    content = f.read()

open_braces = 0
for i, char in enumerate(content):
    if char == '{':
        open_braces += 1
    elif char == '}':
        open_braces -= 1
        if open_braces < 0:
            print(f'Extra closing brace at position {i}')
            break

if open_braces != 0:
    print(f'Unbalanced braces: {open_braces}')
else:
    print('Braces balanced')