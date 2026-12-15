/* eslint-disable no-undef */
import view from './view.js';

const ClientAppSDK = window.purecloud.apps.ClientApp;;
let clientApp = null;

const PlatformClient = require('platformClient');
let platformClient = PlatformClient.ApiClient.instance;

// OAuth
let redirectUri = window.location.origin + window.location.pathname;
//const clientId = '7d7ab35e-646a-4105-9721-737a0f86dfa4';  // Implicit Grant Client ID
const clientId = 'a6ff82f4-0296-4f05-9a4f-b81a7edaa22e';  // PKCE Client ID
//let codeVerifier = platformClient.generatePKCECodeVerifier(128);
//let codeChallenge = await platformClient.computePKCECodeChallenge(codeVerifier);

// API instances
const analyticsApi = new PlatformClient.AnalyticsApi();
const conversationsApi = new PlatformClient.ConversationsApi();
const usersApi = new PlatformClient.UsersApi();
const notificationsApi = new PlatformClient.NotificationsApi();
const routingApi = new PlatformClient.RoutingApi();

// User Values
let userId = null;
let selectedQueueId = '';
let originalUrl = null;
let selectedQueueName = '';

/**
 * Get queues
 * @param {String} queueId Genesys Cloud Queue ID
 * @returns {Promise} the api response
 */
function getQueues(){

    let opts = {
        'pageSize': 25, // Number | Page size
        'pageNumber': 1, // Number | Page number
        'sortBy': 'name', // String | Sort by
        'name': '*Parking*'
    };

    return routingApi.getRoutingQueues(opts)
        .then((data) => {
            data.entities.forEach((queue) => addQueue(queue));
        })
}

function addQueue(queue){
    const option = document.createElement('gux-option');
    option.setAttribute('value', queue.id);
    option.textContent = queue.name;
    document.querySelector('#queueList gux-listbox').appendChild(option);
}

/**
 * Get parked calls from queue
 * @param {String} queueId Genesys Cloud Queue ID
 * @returns {Promise} the api response
 */
function getParkedCallsFromQueue(){
    var queueList = document.getElementById('queueList');
    selectedQueueId = queueList.value;
    const selectedOption = queueList.querySelector(`gux-option[value="${selectedQueueId}"]`);
    selectedQueueName = selectedOption ? selectedOption.textContent : '';

    let intervalTo = moment().utc().add(1, 'h');
    let intervalFrom = intervalTo.clone().subtract(7, 'days');
    let intervalString = intervalFrom.format() + '/' + intervalTo.format();

    let queryBody = {
        'interval': intervalString,
        'order': 'asc',
        'orderBy': 'conversationStart',
        'paging': {
            'pageSize': '100',
            'pageNumber': 1
        },
        'segmentFilters': [
            {
                'type': 'and',
                'predicates': [
                    {
                        'type': 'dimension',
                        'dimension': 'mediaType',
                        'operator': 'matches',
                        'value': 'voice'
                    },
                    {
                        'type': 'dimension',
                        'dimension': 'queueId',
                        'operator': 'matches',
                        'value': selectedQueueId
                    }
                ]
            }
        ],
        'conversationFilters': [
            {
                'type': 'or',
                'predicates': [
                    {
                        'type': 'dimension',
                        'dimension': 'conversationEnd',
                        'operator': 'notExists',
                        'value': null
                    }
                ]
            }
        ]
    };

    return analyticsApi.postAnalyticsConversationsDetailsQuery(queryBody);
}

/**
 * Builds custom parked call objects containing the information from the
 * conversations.
 * @param {Object} conversationsData analytics query results
 * @returns {Promise} array of the custom parked call objects
 */
function buildParkedCallInformation(conversationsData){
    let parkedCalls = [];
    console.log(conversationsData);
    if(!conversationsData.conversations) return [];

    for(let conversation of conversationsData.conversations){
        // If not acd skip, because it might be received by an agent
        if (conversation.participants[conversation.participants.length - 1]
            .purpose != 'acd') continue;

        // Get duration from conversation start
        let durationMinutes = moment.duration(
            moment().utc().diff(moment(conversation.conversationStart))).as('minutes');
        let daysAgo = Math.floor(durationMinutes / (60 * 24));
        let hoursAgo = Math.floor((durationMinutes / 60) % 24);
        let minutesAgo = Math.floor(durationMinutes % 60);
        let parkedCallDuration = '';
        if(daysAgo >= 1) parkedCallDuration += daysAgo + ' day(s) ';
        if(hoursAgo >= 1) parkedCallDuration += hoursAgo + ' hour(s) ';
        parkedCallDuration += minutesAgo + ' minute(s)';

        var customerParticipant = conversation.participants.find((participant) => {
            return ((participant.purpose == 'customer') || (participant.purpose == 'external'));
        });

        var acdParkedQueueParticipant = conversation.participants.findLast((participant) => {
            return ((participant.purpose == 'acd') && (participant.participantName == selectedQueueName));
        });

        var parkedCall = {
            conversationId: conversation.conversationId,
            acdParticipant: acdParkedQueueParticipant.participantId,
            ani: customerParticipant.sessions[0].ani,
            dnis: customerParticipant.sessions[0].dnis,
            duration: parkedCallDuration
        };

        parkedCalls.push(parkedCall);
    }

    return parkedCalls;
}

/**
 * Assign the parked call to the current agent
 * @param {String} conversationId Genesys Cloud conversationId
 * @param {String} acdParticipantId ParticipantId of the acd participant
 */
function assignParkedCallToAgent(conversationId, acdParticipantId){
    view.showLoader('Assigning Parked Call...');

    let body = {
        'transferType': 'Attended',
        'userId': userId
    };
    conversationsApi.postConversationParticipantReplace(conversationId, acdParticipantId, body)
        .then(() => {

            view.hideParkedCallBox(conversationId);
            view.hideLoader();
        })
        .catch((err) => {
            console.log(err);
        });
}

/**
 * Check Queue for new parked calls
 */
function refreshParkedCalls(){
    view.showLoader('Gathering Parked Calls...');
    view.hideBlankParkedCalls();

    return getParkedCallsFromQueue()
        .then((conversations) => {
            // mutate the information from parked calls to prepare for viewing
            var parkedCalls = buildParkedCallInformation(conversations);

            // Show the parked call info on the document
            view.clearParkedCallContainer();
            view.hideLoader();

            clientApp.alerting.setAttentionCount(parkedCalls.length);

            if(parkedCalls.length <= 0){
                view.showBlankParkedCalls();
            }else{
                parkedCalls.forEach((parkedCall) => view.addParkedCallBox(parkedCall));
            }
        })
        .catch((err) => {
            console.log(err);
        });
}

/**
 * Set-up a Notifications listener for new Parked Call Conversations
 * entering the queue
 */
function setQueueListener(){
    let channel = {};
    let topicId = `v2.routing.queues.${selectedQueueId}.conversations.calls`;

    notificationsApi.postNotificationsChannels()
        .then((data) => {
            channel = data;

            return notificationsApi.putNotificationsChannelSubscriptions(
                channel.id, [{'id': topicId}]);
        })
        .then(() => {
            console.log('Subscribed to Queue!');

            let webSocket = new WebSocket(channel.connectUri);
            webSocket.onmessage = function(event){
                let msg = JSON.parse(event.data);
                if((msg.topicName == topicId) && (msg.eventBody.participants.length == 3)){
                    setTimeout(refreshParkedCalls, 3000);
                }
            };
        })
        .catch((err) => {
            console.log('There was a failure.');
            console.error(err);
        });
}

function parseAppParameters(queryString) {
    console.log("Interaction App Query String: " + queryString);

    let appParams = {
        gcLangTag: null,
        gcHostOrigin: null,
        gcTargetEnv: null,
        gcConversationId: null,
        gcWorkitemId: null,
        gcInteractionId: null,
        gcInteractionType: null,
        gcUsePopupAuth: null,
        gcPopupAuthTimeout: null
    };


    if ( queryString.length != 0 ) {
        const pairs = queryString.split('&');

        for (var i = 0; i < pairs.length; i++)
        {
            var currParam = pairs[i].split('=');

            if (currParam[0] === 'gcLangTag') {
                appParams.gcLangTag = currParam[1];
            } else if (currParam[0] === 'gcHostOrigin') {
                appParams.gcHostOrigin = decodeURIComponent(currParam[1]);
            } else if (currParam[0] === 'gcTargetEnv') {
                appParams.gcTargetEnv = currParam[1];
            } else if (currParam[0] === 'gcConversationId') {
                appParams.gcConversationId = currParam[1];
            } else if (currParam[0] === 'gcWorkitemId') {
                appParams.gcWorkitemId = currParam[1];
            } else if (currParam[0] === 'gcInteractionId') {
                appParams.gcInteractionId = currParam[1];
            } else if (currParam[0] === 'gcInteractionType') {
                appParams.gcInteractionType = currParam[1];
            } else if (currParam[0] === 'gcUsePopupAuth') {
                appParams.gcUsePopupAuth = currParam[1];
            } else if (currParam[0] === 'gcPopupAuthTimeout') {
                appParams.gcPopupAuthTimeout = currParam[1];
            } else if (currParam[0] === 'state') {
                console.log("Found 'state' query parameter from implicit grant redirect");
                var stateValue = currParam[1];
                console.log("state = " + stateValue);
                var stateValueDecoded = decodeURIComponent(stateValue);
                console.log("decoded state = " + stateValueDecoded);
                appParams = parseAppParameters(decodeURIComponent(stateValueDecoded));
            }
        }
    }

    return appParams;
}

function retryAuth(){
    document.getElementById('auth-title').style.display = '';
    document.getElementById('auth-spinner').style.display = '';
    const errorEl = document.getElementById('auth-error-msg');
    errorEl.textContent = '';
    errorEl.style.display = 'none';
    document.getElementById('auth-popup-msg').style.display = 'none';
    document.getElementById('retry-auth').style.display = 'none';
    window.location.href = originalUrl;
}

async function waitForUIReady() {
    // Wait for the page and its dependent resources.
    if (document.readyState !== 'complete') {
        await new Promise(resolve => {
            window.addEventListener('load', resolve, { once: true });
        });
    }

    // Wait for fonts.
    await document.fonts.ready;

    // Allow the browser an opportunity to render.
    await new Promise(resolve => {
        requestAnimationFrame(() => {
            requestAnimationFrame(resolve);
        });
    });
}

document.addEventListener('DOMContentLoaded', async () => {

    originalUrl = window.location.href;

    // Parse the query string for integration parameters
    var integrationQueryString = "";
    if ( window.location.search.length !== 0 ) {
        integrationQueryString = window.location.search.substring(1);
    } else if ( window.location.hash.length !== 0 ) {
        integrationQueryString = window.location.hash.substring(1);
    }

    if ( integrationQueryString.length === 0 ) {
        const storedUrl = localStorage.getItem('originalUrl');
        if ( storedUrl ) {
            window.location.href = storedUrl;
            return;
        }
    } else {
        localStorage.setItem('originalUrl', originalUrl);
    }
    var appParams = parseAppParameters(integrationQueryString);

    // Initialize the Client App SDK
    clientApp = new ClientAppSDK({
        gcHostOrigin: appParams.gcHostOrigin,
        gcTargetEnv: appParams.gcTargetEnv
    });

    platformClient.setPersistSettings(true, 'parkinglot');
    platformClient.setEnvironment(clientApp.gcEnvironment);

    // PKCE & Popup Auth Setup
    if (appParams.gcUsePopupAuth === 'true') {

        redirectUri = redirectUri.replace("index.html", "auth_popup.html");

        const popupLeft = Math.round(window.screenX + ((window.outerWidth - 600) / 2));
        const popupTop = Math.round(Window.screenY + ((window.outerHeight - 600) / 2));

        platformClient.updateAuthPopupConfiguration({
            "usePopup": appParams.gcUsePopupAuth === 'true',
            "popupTimeout": appParams.gcPopupAuthTimeout ? appParams.gcPopupAuthTimeout * 1000 : 30000,
            "autoClosePopup": true,
            "autoClosePopupDelay": 20000,
            "popupTarget": "_blank",
            "popupWindowFeatures": `width=600,height=600,left=${popupLeft},top=${popupTop}`,
            "notifyPopup": true,
            "useWindowReplace": false
        });

        // Set AuthPopupStatus handler
        // Update UI based on status
        platformClient.onAuthPopupStatus = (status, msg, identifier) => {
            // status == "INIT": Authentication Popup in progress -> sets UI
            // status == "ERROR" | "AUTH_ERROR" | "TIMEOUT" : Authentication Error -> sets UI
            // status == "AUTHENTICATED" : Authentication Success -> sets UI
            // status == "ABORTED" : Authentication Aborted -> sets UI
            // status == "REDIRECTING" : About to replace location url -> sets UI

            console.log(`AUTH POPUP STATUS RECEIVED: status=${status}, msg=${msg}, identifier=${identifier}`);

            if (status === 'ERROR' || status === 'AUTH_ERROR' || status === 'TIMEOUT' || status === 'ABORTED') {
                const errorEl = document.getElementById('auth-error-msg');
                errorEl.textContent = msg || `Authentication ${status.toLowerCase()}`;
                errorEl.style.display = '';
                document.getElementById('auth-title').style.display = 'none';
                document.getElementById('auth-spinner').style.display = 'none';
                document.getElementById('auth-popup-msg').style.display = '';
                document.getElementById('retry-auth').style.display = '';
            }

            // clientApp.alerting.showToastPopup('Authentication Status', `status=${status}`, {
            //     "type": "info",
            //     "timeout": 5,
            //     "showCloseButton": true
            // });
        }
    }

    // We don't want to popup the auth window until our init overlay has time to display
    await waitForUIReady();
    
    platformClient.loginPKCEGrant(clientId, redirectUri, { state: integrationQueryString })
        .then((data) => {
            console.log(data);

            // Get User Info
            return usersApi.getUsersMe();
        })
        .then((me) => {
            userId = me.id;
            return getQueues();
        })
        .then(() => {
            // Get Available Parked Calls
            const queueList = document.getElementById('queueList');
            const firstOption = queueList.querySelector('gux-option');
            if (firstOption) queueList.value = firstOption.getAttribute('value');
            queueList.addEventListener('change', refreshParkedCalls);
            return refreshParkedCalls();
        })
        .then(() => {
            // Set up queue listener
            return setQueueListener();
        })
        .then(() => {
            document.getElementById('init-overlay').remove();
        })
        .catch((err) => {
            console.log(err);
            const errMsg = err?.message || err?.error_description || err?.error || String(err);
            const errorEl = document.getElementById('auth-error-msg');
            errorEl.textContent = errMsg;
            errorEl.style.display = '';
            document.getElementById('auth-title').style.display = 'none';
            document.getElementById('auth-spinner').style.display = 'none';
            document.getElementById('auth-popup-msg').style.display = '';
            document.getElementById('retry-auth').style.display = '';
        });

    // Global assignment
    window.assignParkedCallToAgent = assignParkedCallToAgent;
    window.refreshParkedCalls = refreshParkedCalls;
    window.retryAuth = retryAuth;
});