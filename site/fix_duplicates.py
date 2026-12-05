import re

with open(r'E:\KenWeb\MercuryFm\site\src\pages\BookingsPage.jsx', 'r', encoding='utf-8') as f:
    content = f.read()

# Find the second occurrence of 'const roomsContent = (' and remove it along with its block
# Find the second occurrence of 'const requestsContent = changeRequestsLoading' and remove it

# Split by the pattern
parts = content.split('const roomsContent = (')
# First part + first occurrence + second occurrence
# We want to keep the first occurrence and remove the second

parts = content.split('const roomsContent = (')
# parts[0] = before first
# parts[1] = first occurrence + rest
# parts[2] = second occurrence + rest (if exists)

if len(parts) > 2:
    # Reconstruct: first part + first occurrence + second part (without the duplicate declaration)
    # The second occurrence starts with 'const roomsContent = ('
    # We need to find where the second block ends
    
    # Reconstruct: parts[0] + 'const roomsContent = (' + parts[1] + (parts[2] with the duplicate removed)
    # Find the end of the second roomsContent block
    second_part = parts[2]
    # Find the end of the second roomsContent block (the closing '})' followed by newline and 'const requestsContent')
    idx = second_part.find('\n  )\n')
    if idx >= 0:
        # Remove from start of second declaration to the end of its block
        # The block ends with '  )\n' followed by newline and 'const requestsContent'
        rest = second_part[idx + len('\n  )\n'):]
        # Now remove the duplicate requestsContent as well
        parts[2] = rest
        content = parts[0] + 'const roomsContent = (' + parts[1] + parts[2]

with open('src/pages/BookingsPage.jsx', 'w', encoding='utf-8') as f:
    f.write(content)

print('Done removing duplicates')