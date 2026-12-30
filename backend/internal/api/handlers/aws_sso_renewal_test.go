package handlers

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/waiyan/bridge/internal/aws"
)

func TestSessionsShowWhichSignInsRenewThemselves(t *testing.T) {
	m := newMappingTest(t) // points HOME at a temporary directory
	m.engine.GET("/sessions", m.handler.ListSessions)
	m.engine.GET("/status", m.handler.CheckAuthStatus)
	storage, startURL := aws.NewStorage(), "https://corp.example.com/start"

	renewable := aws.TokenResult{
		AccessToken: "fake-access-token", RefreshToken: "fake-refresh-token", ClientId: "fake-client", ClientSecret: "fake-client-secret",
		ExpiresAt: time.Now().Add(-time.Hour), StartUrl: startURL, Region: "us-east-1",
	}
	registrationExpired := renewable
	registrationExpired.ClientExpiresAt = time.Now().Add(-time.Minute)
	for name, test := range map[string]struct {
		token                              aws.TokenResult
		isLoggedIn, renewable, sessionOver bool
	}{
		"renewable":            {renewable, true, true, false},
		"before this change":   {aws.TokenResult{AccessToken: "fake-access-token", ExpiresAt: time.Now().Add(time.Hour)}, true, false, false},
		"registration expired": {registrationExpired, false, false, true},
		"ended":                {aws.TokenResult{Ended: true}, false, false, true},
	} {
		t.Run(name, func(t *testing.T) {
			if err := storage.StoreToken(startURL, &test.token); err != nil {
				t.Fatal(err)
			}
			_, answer := m.send(t, t.Context(), http.MethodGet, "/sessions", "")
			session := answer["sessions"].([]any)[0].(map[string]any)
			// Fields that are false are left out.
			if session["isLoggedIn"] != test.isLoggedIn || (session["renewable"] == true) != test.renewable || (session["sessionEnded"] == true) != test.sessionOver {
				t.Errorf("session = %v", session)
			}
			_, status := m.send(t, t.Context(), http.MethodGet, "/status?startUrl="+startURL, "")
			if status["isLoggedIn"] != test.isLoggedIn || status["renewable"] != test.renewable {
				t.Errorf("status = %v", status)
			}
			if text := fmt.Sprint(answer, status); strings.Contains(text, "fake-") {
				t.Errorf("a secret is sent to the browser: %s", text)
			}
		})
	}
}

func TestEndedSignInAnswersLoginRequired(t *testing.T) {
	m := newMappingTest(t)
	m.engine.POST("/sessions/:name/sync", m.handler.SyncSession)
	if err := aws.NewStorage().StoreToken("https://corp.example.com/start", &aws.TokenResult{Ended: true}); err != nil {
		t.Fatal(err)
	}
	recorder := httptest.NewRecorder()
	m.engine.ServeHTTP(recorder, httptest.NewRequest(http.MethodPost, "/sessions/corp/sync", nil))
	if recorder.Code != http.StatusUnauthorized || !strings.Contains(recorder.Body.String(), `"error":"SSO_LOGIN_REQUIRED"`) {
		t.Errorf("%d %s", recorder.Code, recorder.Body)
	}
}

func TestFailedRenewalIsNotALoginRequiredError(t *testing.T) {
	if isLoginRequiredError(fmt.Errorf("%w: login UnauthorizedException", aws.ErrRenewalFailed)) {
		t.Error("a renewal that failed just now asks for a new sign-in")
	}
	if !isLoginRequiredError(fmt.Errorf("sync: %w", aws.ErrSignInRequired)) {
		t.Error("an ended sign-in does not ask for a new one")
	}
}
