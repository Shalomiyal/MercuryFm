with open('src/pages/BookingsPage.jsx', 'r', encoding='utf-8') as f:
    content = f.read()

# Find the second occurrence of 'const requestsContent = changeRequestsLoading'
first = content.find('const requestsContent = changeRequestsLoading')
second = content.find('const requestsContent = changeRequestsLoading', first + 1)

if second != -1:
    # Find the end of the second requestsContent block
    # It ends with '  )' followed by newline
    start = second
    # Find the end of the block - look for '  )' followed by newline and '}' or end of block
    idx = content.find('\n  )\n', second)
    if idx >= 0:
        # Find the end of the block - look for the closing '})' or just '}'
        end_idx = content.find('\n}', second)
        if end_idx >= 0:
            # Remove the duplicate block
            content = content[:second] + content[end_idx + 1:]
            print(f'Removed duplicate requestsContent from {second} to {end_idx + 1}')
        else:
            print('Could not find end of block')
    else:
        print('No duplicate found')

with open('src/pages/BookingsPage.jsx', 'w', encoding='utf-8') as f:
    f.write(content)

print('Done')