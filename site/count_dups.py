with open('src/pages/BookingsPage.jsx', 'r', encoding='utf-8') as f:
    content = f.read()

count_rooms = content.count('const roomsContent = (')
count_requests = content.count('const requestsContent = changeRequestsLoading')
print(f'roomsContent declarations: {count_rooms}')
print(f'requestsContent declarations: {count_requests}')