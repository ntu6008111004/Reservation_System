// Optional: one NotebookLM notebook per summarised meeting, with the summary Doc, the transcript and
// Gemini's notes as its sources, so people can ask NotebookLM questions about the meeting or have
// it make an audio/video overview, mind map or infographic.
//
// Uses the NotebookLM Enterprise API (Google Cloud, Discovery Engine). The API can create notebooks
// and add sources; it does not write summaries itself (that is MeetingSummaryService + Gemini).
// Off until these Script Properties are set:
//   NOTEBOOKLM_PROJECT_NUMBER  Google Cloud project number that has NotebookLM Enterprise
//   NOTEBOOKLM_LOCATION        global | us | eu (default global)
// and the manifest has the scope https://www.googleapis.com/auth/cloud-platform (adding it means
// the system account must authorize the script again — see MEETING_SUMMARY_SETUP.md).
var NotebookLmService = (function () {
  function settings() {
    var props = PropertiesService.getScriptProperties();
    return {
      projectNumber: String(props.getProperty('NOTEBOOKLM_PROJECT_NUMBER') || '').trim(),
      location: String(props.getProperty('NOTEBOOKLM_LOCATION') || 'global').trim().toLowerCase()
    };
  }

  function configured() {
    return /^\d{4,}$/.test(settings().projectNumber);
  }

  function status() {
    var config = settings();
    return { configured: configured(), projectNumber: config.projectNumber, location: config.location };
  }

  function baseUrl(config) {
    return 'https://' + config.location + '-discoveryengine.googleapis.com/v1alpha/projects/' + config.projectNumber +
      '/locations/' + config.location + '/notebooks';
  }

  function call(url, payload) {
    var response = UrlFetchApp.fetch(url, {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
      muteHttpExceptions: true,
      payload: JSON.stringify(payload)
    });
    var code = response.getResponseCode();
    if (code < 200 || code >= 300) throw new Error('NotebookLM API ' + code + ': ' + String(response.getContentText()).slice(0, 500));
    var body = response.getContentText();
    return body ? JSON.parse(body) : {};
  }

  // sources: [{ documentId, name }] — Google Docs in Drive.
  function publish(booking, sources) {
    if (!configured()) return { status: 'NOT_CONFIGURED' };
    var config = settings();
    var notebook = call(baseUrl(config), { title: 'ประชุม: ' + String(booking.title || '').slice(0, 150) });
    var notebookId = notebook.notebookId || String(notebook.name || '').split('/').pop();
    if (!notebookId) throw new Error('NotebookLM API did not return the new notebook.');
    var seen = {};
    var contents = (sources || []).filter(function (source) {
      if (!source.documentId || seen[source.documentId]) return false;
      seen[source.documentId] = true;
      return true;
    }).map(function (source) {
      return { googleDriveContent: { documentId: source.documentId, mimeType: 'application/vnd.google-apps.document', sourceName: source.name } };
    });
    var added = contents.length ? call(baseUrl(config) + '/' + encodeURIComponent(notebookId) + '/sources:batchCreate', { userContents: contents }) : {};
    return {
      status: 'CREATED',
      notebookId: notebookId,
      sourceCount: (added.sources || []).length || contents.length,
      url: 'https://notebooklm.cloud.google.com/' + config.location + '/notebook/' + notebookId + '?project=' + config.projectNumber
    };
  }

  return {
    configured: configured,
    status: status,
    publish: publish
  };
})();
