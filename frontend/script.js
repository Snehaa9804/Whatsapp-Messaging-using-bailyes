document.addEventListener('DOMContentLoaded', () => {
    // DOM Elements
    const sessionIdInput = document.getElementById('sessionId');
    const connectBtn = document.getElementById('connectBtn');
    const connectionStatusDiv = document.getElementById('connectionStatus');
    const qrContainer = document.getElementById('qrContainer');
    const senderContainer = document.getElementById('senderContainer');
    const resultsContainer = document.getElementById('resultsContainer');
    const messageForm = document.getElementById('messageForm');
    const sendBtn = document.getElementById('sendBtn');
    const liveResultsDiv = document.getElementById('liveResults');
    const downloadBtn = document.getElementById('downloadBtn');

    let statusInterval;
    let allResults = []; // To store results for CSV download

    // --- Event Listeners ---
    connectBtn.addEventListener('click', handleConnect);
    messageForm.addEventListener('submit', handleSendMessage);
    downloadBtn.addEventListener('click', downloadResults);

    // --- Connection Functions (mostly unchanged) ---
    async function handleConnect() {
        // ... (same as before)
        const sessionId = sessionIdInput.value.trim();
        if (!sessionId) { alert('Please enter a Phone Number / Session ID.'); return; }
        clearStatus();
        qrContainer.innerHTML = '';
        updateStatus('Initializing session...', 'info');
        senderContainer.hidden = true;
        resultsContainer.hidden = true;
        if (statusInterval) clearInterval(statusInterval);
        await getQrCode(sessionId);
        statusInterval = setInterval(() => checkStatus(sessionId), 3000);
    }
    async function getQrCode(sessionId) {
        // ... (same as before)
        try {
            const response = await fetch(`/qr/${sessionId}`);
            const data = await response.json();
            if (data.status && data.qr) {
                qrContainer.innerHTML = '<img id="qrCode" src="" alt="QR Code">';
                document.getElementById('qrCode').src = data.qr;
                updateStatus('Scan the QR Code with your phone.', 'info');
            } else if (data.message === "Already Connected") {
                updateStatus('Yay! You are already connected.', 'success');
                senderContainer.hidden = false;
                qrContainer.innerHTML = '';
                if(statusInterval) clearInterval(statusInterval);
            } else {
                updateStatus(data.message || 'QR not available. Checking status...', 'info');
            }
        } catch (error) { console.error('Error fetching QR:', error); updateStatus('Error fetching QR code.', 'error'); qrContainer.innerHTML = ''; }
    }
    async function checkStatus(sessionId) {
        // ... (same as before)
        try {
            const response = await fetch(`/status/${sessionId}`);
            const data = await response.json();
            if (data.status) {
                updateStatus('Connection successful!', 'success');
                senderContainer.hidden = false;
                qrContainer.innerHTML = '';
                clearInterval(statusInterval);
            }
        } catch (error) { console.error('Error checking status:', error); updateStatus('Disconnected. Could not check status.', 'error'); clearInterval(statusInterval); }
    }

    // --- Message Sending & Results (HEAVILY MODIFIED) ---
    async function handleSendMessage(event) {
        event.preventDefault();
        
        // Reset UI for new batch
        allResults = [];
        liveResultsDiv.innerHTML = '';
        resultsContainer.hidden = false;
        downloadBtn.hidden = true;
        
        sendBtn.setAttribute('aria-busy', 'true');
        sendBtn.disabled = true;

        const formData = new FormData(messageForm);
        const sessionId = sessionIdInput.value.trim();

        try {
            const response = await fetch(`/send-message/${sessionId}`, {
                method: 'POST',
                body: formData
            });

            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';

            // Read the stream
            while (true) {
                const { value, done } = await reader.read();
                if (done) break;

                buffer += decoder.decode(value, { stream: true });
                
                // Process buffer line by line
                const lines = buffer.split('\n\n');
                buffer = lines.pop(); // Keep the last partial line in buffer

                for (const line of lines) {
                    if (line.startsWith('event: done')) {
                        addResultItem('All messages processed.', 'done');
                        downloadBtn.hidden = false; // Show download button
                        return; // Exit the loop
                    }
                    if (line.startsWith('data:')) {
                        const dataStr = line.substring(5);
                        const result = JSON.parse(dataStr);
                        
                        if(result.error) {
                            addResultItem(`ERROR: ${result.error}`, 'error');
                            return; // Stop on critical error
                        }

                        allResults.push(result); // Save for CSV download
                        
                        const message = result.status
                            ? `✅ Sent successfully to: ${result.number}`
                            : `❌ Failed for ${result.number}: ${result.message}`;
                        const type = result.status ? 'success' : 'error';
                        addResultItem(message, type);
                    }
                }
            }
        } catch (error) {
            console.error('Error processing stream:', error);
            addResultItem('A critical error occurred. Check the console.', 'error');
        } finally {
            sendBtn.setAttribute('aria-busy', 'false');
            sendBtn.disabled = false;
        }
    }
    
    function addResultItem(message, type) {
        const item = document.createElement('p');
        item.className = `result-item ${type}`;
        item.textContent = message;
        liveResultsDiv.appendChild(item);
        liveResultsDiv.scrollTop = liveResultsDiv.scrollHeight; // Auto-scroll
    }

    function downloadResults() {
        if (allResults.length === 0) {
            alert('No results to download.');
            return;
        }
        
        const headers = ['Number', 'Status', 'Message'];
        const csvRows = [headers.join(',')];

        for (const result of allResults) {
            const status = result.status ? 'Success' : 'Failure';
            // Escape commas in message by putting it in quotes
            const message = `"${result.message.replace(/"/g, '""')}"`;
            csvRows.push([result.number, status, message].join(','));
        }

        const csvString = csvRows.join('\n');
        const blob = new Blob([csvString], { type: 'text/csv;charset=utf-8;' });
        
        const link = document.createElement('a');
        const url = URL.createObjectURL(blob);
        link.setAttribute('href', url);
        link.setAttribute('download', 'whatsapp_results.csv');
        link.style.visibility = 'hidden';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    }
    
    // --- UI Helper Functions ---
    function updateStatus(message, type) {
        connectionStatusDiv.textContent = message;
        connectionStatusDiv.className = `status-box ${type}`;
    }
    
    function clearStatus() {
        connectionStatusDiv.textContent = '';
        connectionStatusDiv.className = 'status-box';
    }
});