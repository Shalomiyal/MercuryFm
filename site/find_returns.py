import re

with open(r'E:\KenWeb\MercuryFm\site\src\pages\RoomStatusPage.jsx', 'r', encoding='utf-8') as f:
    content = f.read()

# Find all 'return (' occurrences at start of line (indented)
lines = content.split('\n')
return_lines = []
for i, line in enumerate(lines):
    if line.strip() == 'return (':
        return_lines.append(i+1)

print('Return statements at lines:', return_lines)

# Find the end of first return (matching closing paren)
if len(return_lines) >= 2:
    first_return_line = return_lines[0] - 1  # 0-indexed
    second_return_line = return_lines[1] - 1
    
    # Find the closing of first return
    paren_count = 0
    found_first_return = False
    for i in range(first_return_line, len(lines)):
        line = lines[i]
        if i == first_return_line:
            # Count opening parens in return line
            paren_count += line.count('(')
            paren_count -= line.count(')')
            found_first_return = True
        elif found_first_return:
            paren_count += line.count('(')
            paren_count -= line.count(')')
            if paren_count <= 0:
                print(f'First return closes at line {i+1}: {line.strip()}')
                break
    
    print(f'First return: lines {return_lines[0]} to {i+1}')
    print(f'Second return starts at line {return_lines[1]}')
