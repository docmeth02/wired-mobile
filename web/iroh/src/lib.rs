//! The part of iroh that the page needs: a connection to the bouncer, found by its key, that carries requests.

// Only for its feature, without which there are no random numbers in a browser.
use getrandom as _;
use iroh::{Endpoint, EndpointId, RelayMode, RelayUrl, endpoint::{Connection, RecvStream, SendStream, presets}};
use wasm_bindgen::prelude::*;

/// The bouncer listens for the same name, see `IrohWay.swift`.
const PROTOCOL: &[u8] = b"wired-mobile/1";
/// For a connection with one stream that stays open.
const LINE_PROTOCOL: &[u8] = b"wired-mobile/line/1";
const MAXIMUM_ANSWER: usize = 4 * 1024 * 1024;

#[wasm_bindgen(start)]
fn start() {
    console_error_panic_hook::set_once();
}

/// Everything that can go wrong here is only shown.
fn describe(error: impl std::fmt::Display) -> JsError {
    JsError::new(&error.to_string())
}

/// This phone in the network of iroh. It stays when a connection is lost.
#[wasm_bindgen]
pub struct Phone(Endpoint);

#[wasm_bindgen]
impl Phone {
    /// With the relays of the bouncer, as those that iroh brings along don't work in Safari, see `IrohWay.swift`.
    pub async fn start(relays: Vec<String>) -> Result<Phone, JsError> {
        let relays: Vec<RelayUrl> = relays.iter().map(|url| url.parse()).collect::<Result<_, _>>().map_err(describe)?;

        Endpoint::builder(presets::N0).relay_mode(RelayMode::custom(relays)).bind().await.map(Phone).map_err(describe)
    }

    pub async fn connect(&self, bouncer: String) -> Result<Way, JsError> {
        let id: EndpointId = bouncer.parse().map_err(describe)?;

        self.0.connect(id, PROTOCOL).await.map(Way).map_err(describe)
    }

    /// Ends all its connections.
    pub async fn close(&self) {
        self.0.close().await;
    }

    pub async fn open(&self, bouncer: String) -> Result<Line, JsError> {
        let id: EndpointId = bouncer.parse().map_err(describe)?;
        let connection = self.0.connect(id, LINE_PROTOCOL).await.map_err(describe)?;
        let (send, receive) = connection.open_bi().await.map_err(describe)?;

        Ok(Line { connection, sender: Some(Sender(send)), receiver: Some(Receiver(receive)) })
    }
}

/// An open connection to the bouncer.
#[wasm_bindgen]
pub struct Way(Connection);

#[wasm_bindgen]
impl Way {
    /// Each request has a stream of its own, which ends with it.
    pub async fn call(&self, request: Vec<u8>) -> Result<Vec<u8>, JsError> {
        let (mut send, mut receive) = self.0.open_bi().await.map_err(describe)?;

        send.write_all(&request).await.map_err(describe)?;
        send.finish().map_err(describe)?;

        receive.read_to_end(MAXIMUM_ANSWER).await.map_err(describe)
    }

    /// Why the connection has ended, or nothing while it is open.
    pub fn ended(&self) -> Option<String> {
        self.0.close_reason().map(|reason| reason.to_string())
    }

    pub fn close(&self) {
        self.0.close(0u8.into(), b"done");
    }
}

/// Whole messages in both directions. Each begins with its length, four bytes.
#[wasm_bindgen]
pub struct Line {
    connection: Connection,
    sender: Option<Sender>,
    receiver: Option<Receiver>,
}

#[wasm_bindgen]
impl Line {
    /// Can be taken once, like the other one. They are apart because both are used at the same time.
    #[wasm_bindgen(js_name = takeSender)]
    pub fn take_sender(&mut self) -> Option<Sender> {
        self.sender.take()
    }

    #[wasm_bindgen(js_name = takeReceiver)]
    pub fn take_receiver(&mut self) -> Option<Receiver> {
        self.receiver.take()
    }

    pub fn close(&self) {
        self.connection.close(0u8.into(), b"done");
    }
}

#[wasm_bindgen]
pub struct Sender(SendStream);

#[wasm_bindgen]
impl Sender {
    pub async fn send(&mut self, message: Vec<u8>) -> Result<(), JsError> {
        let mut whole = (message.len() as u32).to_be_bytes().to_vec();
        whole.extend(message);

        self.0.write_all(&whole).await.map_err(describe)
    }
}

#[wasm_bindgen]
pub struct Receiver(RecvStream);

#[wasm_bindgen]
impl Receiver {
    pub async fn receive(&mut self) -> Result<Vec<u8>, JsError> {
        let mut length = [0; 4];
        self.0.read_exact(&mut length).await.map_err(describe)?;
        let length = u32::from_be_bytes(length) as usize;

        if length > MAXIMUM_ANSWER {
            return Err(JsError::new("The message is too long."));
        }

        let mut message = vec![0; length];
        self.0.read_exact(&mut message).await.map_err(describe)?;

        Ok(message)
    }
}
