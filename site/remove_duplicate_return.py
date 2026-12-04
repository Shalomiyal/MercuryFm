with open(r'E:\KenWeb\MercuryFm\site\src\pages\RoomStatusPage.jsx', 'r', encoding='utf-8') as f:
    lines = f.readlines()

# Remove lines 946-1144 (1-indexed) which is the first return block
# Convert to 0-indexed: 945 to 1143 inclusive
start_idx = 945  # line 946
end_idx = 1143   # line 1144

print(f'Removing lines {start_idx+1} to {end_idx+1} (0-indexed: {start_idx} to {end_idx})')
print(f'Total lines before: {len(lines)}')

# Verify the content
print(f'Line {start_idx+1}: {lines[start_idx].strip()}')
print(f'Line {end_idx+1}: {lines[end_idx].strip()}')

# Remove the block
new_lines = lines[:start_idx] + lines[end_idx+1:]

print(f'Total lines after: {len(new_lines)}')

with open(r'E:\KenWeb\MercuryFm\site\src\pages\RoomStatusPage.jsx', 'w', encoding='utf-8') as f:
    f.writelines(new_lines)

print('File saved successfully')